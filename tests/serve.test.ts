import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/markc.mjs", import.meta.url));
const pauseWebSwap = new URL("./fixtures/pause-web-swap.mjs", import.meta.url).href;

async function until(
  check: () => boolean | Promise<boolean>,
  { timeoutMs = 10_000, timeoutMessage }: { timeoutMs?: number; timeoutMessage?: () => string } = {},
) {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() >= deadline) throw new Error(timeoutMessage?.() ?? "Timed out waiting for the preview");
    await delay(50);
  }
}

async function startPreview(t: TestContext, ...args: string[]) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "markc-serve-"));
  const book = path.join(tmp, "book");
  const source = path.join(tmp, "src");
  await fs.mkdir(book);
  await fs.mkdir(source);
  const chapter = path.join(book, "intro.md");
  const markdown = "# Example\n\n::code[@src/example.py]\n";
  await fs.writeFile(chapter, markdown);
  await fs.writeFile(path.join(source, "example.py"), "first_version");
  await fs.writeFile(path.join(book, "preview.json"), JSON.stringify({
    docs: "*.md", repos: { src: "../src" }, outDir: "output",
  }));
  const started = performance.now();
  const proc = spawn(process.execPath, ["--import", pauseWebSwap, bin, "serve", "preview.json", "--port", "0", ...args], { cwd: book });
  const exited = once(proc, "exit");
  const logs = { stdout: "", stderr: "" };
  proc.stdout.on("data", chunk => { logs.stdout += chunk; });
  proc.stderr.on("data", chunk => { logs.stderr += chunk; });
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    proc.kill();
    await exited;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const previewDetails = () => [
    `elapsed=${Math.round(performance.now() - started)}ms, exit=${proc.exitCode}, signal=${proc.signalCode}`,
    `stdout: ${logs.stdout.trimEnd() || "(empty)"}`,
    `stderr: ${logs.stderr.trimEnd() || "(empty)"}`,
  ].join("\n");
  await until(() => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`Preview exited before reporting its URL\n${previewDetails()}`);
    }
    return logs.stdout.includes("Preview:");
  }, {
    // The URL is announced after the cold CLI load and first complete build.
    timeoutMs: 30_000,
    timeoutMessage: () => `Timed out waiting for the preview URL\n${previewDetails()}`,
  });
  const base = logs.stdout.match(/Preview: (http:\/\/\S+\/)/)![1];
  return { book, source, chapter, markdown, base, controller, logs, previewDetails };
}

test("serve binds --host and prints a usable IPv6 preview URL", async t => {
  if (!Object.values(os.networkInterfaces()).flat().some(addr => addr?.address === "::1")) {
    return t.skip("IPv6 loopback unavailable");
  }
  const { base } = await startPreview(t, "--host", "::1");
  assert.match(base, /^http:\/\/\[::1\]:\d+\/$/);
  const response = await fetch(base + "intro.html", { signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /first_version/);
});

test("serve publishes, reloads referenced sources, and recovers from a broken edit", async t => {
  const { book, source, chapter, markdown, base, controller, logs, previewDetails } = await startPreview(t);
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  // until() can check its deadline only between completed requests.
  const request = (file: string, method = "GET") =>
    fetch(base + file, { method, signal: AbortSignal.timeout(10_000) });
  async function page() {
    const res = await request("intro.html");
    assert.equal(res.status, 200);
    return res.text();
  }
  const initial = await page();
  await fs.writeFile(path.join(book, "serve.log"), "preview started");
  await delay(400);
  assert.equal(await page(), initial, "a log write must not change the build revision");
  assert.match(initial, /first_version/);
  assert.match(initial, /EventSource/);
  assert.match(initial, /<script data-markc-serve>/);
  assert.doesNotMatch(await fs.readFile(path.join(book, "output/web/intro.html"), "utf8"), /EventSource|data-markc-serve/);
  assert.equal((await request("")).status, 200);
  assert.equal((await request("preview.json")).status, 404);
  const css = await request("theme.css");
  assert.match(css.headers.get("content-type") ?? "", /text\/css/);
  assert.ok((await css.text()).length > 0);

  // Bound each pending SSE operation, not the lifetime of the connection
  // (which also includes file edits, builds and the deliberately paused swap).
  async function waitForSse<T>(operation: Promise<T>) {
    const timeout = setTimeout(() => {
      controller.abort(new Error("Timed out waiting for SSE\n" + previewDetails()));
    }, 10_000);
    try {
      return await operation;
    } finally {
      clearTimeout(timeout);
    }
  }
  const events = await waitForSse(fetch(base + "__markc/events", { signal: controller.signal }));
  const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
  async function readRevision() {
    const { value, done } = await waitForSse(reader.read());
    assert.ok(!done && value.startsWith("data: "), "Expected an SSE revision");
    return value.slice("data: ".length).trim();
  }
  const revision = await readRevision();
  assert.ok(initial.includes(revision));

  await fs.writeFile(chapter, "# Example\n\n:ref[missing]");
  await until(() => logs.stderr.includes("Unresolved reference"));
  assert.equal(await page(), initial);

  await fs.writeFile(chapter, markdown + "\nRepaired chapter\n");
  // Polling the page here could lose the race halfway through sendFile: the
  // request would await the build while the fixture waited for another request.
  await until(() => logs.stdout.includes("[fixture] web swap paused"), {
    timeoutMessage: () => "Timed out waiting for the web directory swap\n" + previewDetails(),
  });
  const repaired = await page();
  assert.match(repaired, /Repaired chapter/);
  const next = await readRevision();
  assert.notEqual(next, revision);
  assert.ok(repaired.includes(next), "the request during the swap must get the new revision");

  await fs.writeFile(path.join(source, "example.py"), "second_version");
  await until(async () => (await page()).includes("second_version"));
  await fs.writeFile(chapter, markdown.replace("example.py", "new.py"));
  await until(() => logs.stderr.includes("Source file not found: new.py"));
  await fs.writeFile(path.join(source, "new.py"), "new_dependency");
  await until(async () => (await page()).includes("new_dependency"));

  await fs.writeFile(path.join(book, "second.md"), "# New chapter\n");
  await until(async () => (await request("second.html", "HEAD")).ok);
});
