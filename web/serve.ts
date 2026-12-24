import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { watch } from "chokidar";
import { lookup } from "mrmime";

import { flattenDocInputs } from "../core/compiler.js";
import { excludedOutputs } from "../core/output.js";
import type { MarkcConfig } from "../core/types.js";

const eventsPath = "/__markc/events";

function reloadScript(version: string) {
  return `<script data-markc-serve>(() => {
    const events = new EventSource("${eventsPath}");
    events.onmessage = event => {
      if (event.data !== "${version}") {
        events.close();
        location.reload();
      }
    };
  })();</script>`;
}

async function sendFile(root: string, pathname: string, res: ServerResponse, version: string) {
  const file = await fs.realpath(path.join(root, pathname.endsWith("/") ? pathname + "index.html" : pathname));
  const relative = path.relative(await fs.realpath(root), file);
  if (relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)) {
    res.writeHead(404).end();
    return;
  }
  const handle = await fs.open(file);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", lookup(file) ?? "application/octet-stream");
    if (res.req.method === "HEAD") {
      res.end();
    } else if (file.endsWith(".html")) {
      const html = await handle.readFile("utf8");
      res.end(html.replace(/<\/body>\s*<\/html>\s*$/i, reloadScript(version) + "</body></html>"));
    } else {
      res.setHeader("Content-Length", stat.size);
      await pipeline(handle.createReadStream({ autoClose: false }), res);
    }
  } finally {
    await handle.close();
  }
}

function watchInputs(config: MarkcConfig, outDir: string, changed: () => void) {
  const absolute = (name: string) => path.resolve(config.rootDir, name);
  const docPaths = flattenDocInputs(config.docs).map(absolute);
  const roots: string[] = [];
  const patterns: string[] = [];
  const entries: string[] = [];
  for (const doc of docPaths) {
    const wildcard = doc.search(/[*?[\]{}]/);
    if (wildcard < 0) {
      roots.push(doc);
      entries.push(doc);
    } else {
      roots.push(path.dirname(doc.slice(0, wildcard) + "_"));
      patterns.push(doc);
    }
  }
  const assets = [config.assets ?? []].flat().map(absolute);
  const files = [config.bib, config.site?.favicon].flatMap(name => name ? [absolute(name)] : []);
  const outputs = excludedOutputs(config.rootDir, outDir);
  const watcher = watch([...new Set([...roots, ...assets, ...files])], {
    ignoreInitial: true,
    ignored: filename => {
      const name = path.basename(filename);
      return name.startsWith(".") || name === "node_modules" || name === "__pycache__"
        || outputs.some(dir => filename === dir || filename.startsWith(dir + path.sep));
    },
  });
  const referenced = new Set<string>();
  function isConfiguredInput(file: string) {
    return files.includes(file) || assets.some(dir => file === dir || file.startsWith(dir + path.sep))
      || entries.some(doc => file === doc || (file.startsWith(doc + path.sep) && file.toLowerCase().endsWith(".md")))
      || patterns.some(pattern => path.matchesGlob(file, pattern));
  }
  watcher.on("all", (_event, file) => {
    if (referenced.has(file) || isConfiguredInput(file)) changed();
  });
  return {
    watcher,
    track(file: string) {
      if (referenced.has(file) || isConfiguredInput(file)) return;
      referenced.add(file);
      watcher.add(file);
    },
    prune(used: Set<string>) {
      for (const file of referenced) {
        if (!used.has(file)) {
          referenced.delete(file);
          watcher.unwatch(file);
        }
      }
    },
  };
}

export async function serve(
  config: MarkcConfig,
  { host, port }: { host: string; port: number },
  build: (watchFile: (file: string) => void) => Promise<void>,
) {
  const outDir = path.resolve(config.rootDir, config.outDir ?? "dist");
  const webDir = path.join(outDir, "web");
  const clients = new Set<ServerResponse>();
  let version = randomUUID();
  let ready = false;
  let running: Promise<void> | undefined;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
      if (pathname.includes("\0")) throw new Error();
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (pathname === eventsPath && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${version}\n\n`);
      clients.add(res);
      res.on("close", () => clients.delete(res));
      return;
    }
    if (!ready) {
      res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" })
        .end("Waiting for a successful markc build. See the terminal." + reloadScript(version));
      return;
    }
    while (!res.destroyed) {
      const readVersion = version;
      const buildAtOpen = running;
      try {
        await sendFile(webDir, pathname, res, readVersion);
        return;
      } catch (error) {
        if (res.destroyed || res.headersSent) return;
        const code = (error as NodeJS.ErrnoException).code;
        const missing = code === "ENOENT" || code === "ENOTDIR";
        const build = running ?? buildAtOpen;
        // A read can land between moving the old web directory and installing the new one.
        if (missing && (build || readVersion !== version)) {
          await build;
          continue;
        }
        res.writeHead(missing ? 404 : 500).end();
        return;
      }
    }
  });

  // Coalesce editor save bursts, and queue another pass if a save overlaps a build.
  let dirty = false;
  let timer: NodeJS.Timeout | undefined;
  let stopping = false;
  async function rebuild() {
    while (dirty && !stopping) {
      dirty = false;
      try {
        const used = new Set<string>();
        await build(file => {
          used.add(file);
          inputs.track(file);
        });
        inputs.prune(used);
        ready = true;
        version = randomUUID();
        for (const client of clients) client.write(`data: ${version}\n\n`);
      } catch (error) {
        console.error("[markc] Build failed:", error instanceof Error ? error.message : error);
      }
    }
  }
  function flush() {
    running ??= rebuild().finally(() => { running = undefined; });
    return running;
  }

  const inputs = watchInputs(config, outDir, () => {
    if (stopping) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(flush, 120);
  });
  const { watcher } = inputs;
  let signalStop!: () => void;
  const stopped = new Promise<void>(resolve => { signalStop = resolve; });
  const stop = () => {
    stopping = true;
    signalStop();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const listening = once(server, "listening");
    const watching = once(watcher, "ready");
    server.listen({ host, port });
    await Promise.race([Promise.all([listening, watching]), stopped]);
    if (stopping) return;
    watcher.on("error", error => console.error("[markc] Watch error:", error));
    dirty = true;
    await flush();
    if (stopping) return;
    const address = server.address();
    if (address && typeof address === "object") {
      const bound = address.address;
      const local = bound === "0.0.0.0" ? "127.0.0.1" : bound === "::" ? "::1" : bound;
      const urlHost = address.family === "IPv6" ? `[${local}]` : local;
      console.log(`[markc] Preview: http://${urlHost}:${address.port}/ (watching for changes)`);
      if (bound !== local) console.log(`[markc] Listening on all interfaces (${bound})`);
    }
    await stopped;
  } finally {
    stopping = true;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    clearTimeout(timer);
    for (const client of clients) client.end();
    server.close();
    await watcher.close();
    await running;
  }
}
