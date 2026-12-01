import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";

import { compileProject, writeLayer1Outputs } from "../core/compiler.js";
import { publishBuild } from "../core/output.js";
import { defaultPlugins } from "../plugins/index.js";
import { renderStaticSite } from "../web/render-site.js";

async function project(t: TestContext) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-regression-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  return { rootDir, docs: ".", plugins: defaultPlugins() };
}

test("chapter links and definitions resolve source-relative paths, output names, and anchors", async t => {
  const cfg = await project(t);
  await fs.mkdir(path.join(cfg.rootDir, "chapters"));
  await fs.mkdir(path.join(cfg.rootDir, "assets"));
  await fs.writeFile(path.join(cfg.rootDir, "assets/handout.md"), "# Handout");
  const intro = path.join(cfg.rootDir, "intro.md");
  await fs.writeFile(intro, [
    "# Intro",
    "[next](chapters/02%20结果.md?lang=zh#topic)",
    "[details][ref]",
    "",
    "[ref]: chapters/02%20结果.md#note",
    "",
    "[external](https://example.com/02.md#topic)",
    "",
    ':ref[results#note] :ref[line 1]{to="results#procedure:L1"} :ref[results#snippet]',
  ].join("\n"));
  await fs.writeFile(path.join(cfg.rootDir, "chapters/02 结果.md"), [
    "---", "id: results", "---", "# Results {#topic}",
    "[download](../assets/handout.md)",
    ":::note{#note}", "Details.", ":::",
    ":::algorithm{#procedure}", "Load Q", ":::",
    "::code[@src/sample.ts]{#snippet}", "See :ref[note].",
  ].join("\n"));
  await fs.writeFile(path.join(cfg.rootDir, "sample.ts"), "export const x = 1;");
  const options = { ...cfg, docs: ["intro.md", "chapters"], repos: { src: "." }, assets: "assets" };
  const result = await compileProject(options);
  assert.deepEqual(result.errors, []);
  const web = JSDOM.fragment(result.pages.find(p => p.docId === "intro")!.html);
  const hrefs = Array.from(web.querySelectorAll("a"), a => a.getAttribute("href"));
  for (const target of ["results.html?lang=zh#topic", "results.html#note", "https://example.com/02.md#topic"]) {
    assert.ok(hrefs.includes(target), target);
  }
  assert.match(result.rawMarkdown.results, /\[download\]\(assets\/handout\.md\)/);
  const raw = result.rawMarkdown.intro;
  for (const target of ["results.md?lang=zh#topic", "results.md#note", "results.md#procedure", "results.md#snippet"]) {
    assert.ok(raw.includes(target), raw);
  }
  for (const id of ["topic", "note", "procedure", "snippet"]) {
    assert.ok(result.rawMarkdown.results.includes(`<a id="${id}"></a>`));
  }
  assert.match(result.rawMarkdown.results, /\[Note\]\(#note\)/);
  await fs.writeFile(intro, "[missing](unknown.md)\n");
  assert.match((await compileProject(options)).errors.map(e => e.message).join(" "), /Unknown chapter/);
  await fs.writeFile(intro, "[missing](chapters/02%20结果.md#absent)\n");
  assert.match((await compileProject(options)).errors.map(e => e.message).join(" "), /Unknown anchor/);
});

test("export complete SVGs per chapter and keep grouped series side by side within each facet", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "data.csv"),
    "x,panel,series,y\nCPU,A,first,3\nCPU,A,second,7\nCPU,B,first,2\nCPU,B,second,4\n");
  for (const [doc, mark] of [["grouped", "bar"], ["stacked", "bar-stack"]]) {
    await fs.writeFile(path.join(cfg.rootDir, doc + ".md"),
      `# ${doc}\n:::chart{mark="${mark}" src="data.csv" x="x" y="y" facet="panel" series="series"}\n:::\n`);
  }
  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  for (const page of result.pages) {
    const file = `assets/charts/${page.docId}/chart-0.svg`;
    assert.ok(result.rawMarkdown[page.docId].includes(file));
    const svg = new JSDOM(result.rawAssets[file], { contentType: "image/svg+xml" }).window.document;
    assert.equal(svg.documentElement.getAttribute("width"), "720");
    assert.match(svg.querySelector('[aria-label="color legend"]')!.textContent!, /firstsecond/);
    assert.ok(svg.querySelector('[aria-label^="y-axis"]'));
    for (const dom of [svg, JSDOM.fragment(page.html)]) {
      const bars = Array.from(dom.querySelectorAll('g[aria-label="bar"] rect'));
      assert.equal(bars.length, 4);
      const [a, b] = bars;
      const bottom = (r: Element) => Number(r.getAttribute("y")) + Number(r.getAttribute("height"));
      if (page.docId === "grouped") {
        assert.notEqual(a.getAttribute("x"), b.getAttribute("x"));
        assert.equal(bottom(a), bottom(b));
      } else {
        assert.equal(a.getAttribute("x"), b.getAttribute("x"));
        assert.equal(Number(a.getAttribute("y")), bottom(b));
      }
    }
  }
});

test("empty chart measurements report the CSV row while zero remains valid", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "doc.md"), '# Chart\n:::chart{src="data.csv"}\n:::\n');
  await fs.writeFile(path.join(cfg.rootDir, "data.csv"), "step,tflops\n1,0\n2,\n");
  const result = await compileProject(cfg);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].message, /row 3.*tflops/);
});

test("repeated directory and glob builds skip the configured output and retire deleted artifacts", async t => {
  const cfg = { ...await project(t), outDir: "public/output", assets: "assets" };
  const dest = path.join(cfg.rootDir, cfg.outDir);
  await fs.mkdir(path.join(cfg.rootDir, "assets"));
  await fs.writeFile(path.join(cfg.rootDir, "assets/old.svg"), "<svg/>");
  await fs.writeFile(path.join(cfg.rootDir, "one.md"), "# One");
  await fs.writeFile(path.join(cfg.rootDir, "two.md"), "# Two");
  async function build(docs: string) {
    const result = await compileProject({ ...cfg, docs });
    assert.deepEqual(result.errors, []);
    await publishBuild(dest, async stage => {
      await writeLayer1Outputs(stage, result, cfg);
      await renderStaticSite(stage, result, cfg);
    });
    return result.pages.map(p => p.docId);
  }
  assert.deepEqual(await build("."), ["one", "two"]);
  assert.deepEqual(await build("**/*.md"), ["one", "two"]);
  await fs.unlink(path.join(cfg.rootDir, "two.md"));
  await fs.unlink(path.join(cfg.rootDir, "assets/old.svg"));
  assert.deepEqual(await build("."), ["one"]);
  for (const old of ["web/two.html", "raw/two.md", "ir/two.json", "web/assets/old.svg", "raw/assets/old.svg"]) {
    await assert.rejects(fs.access(path.join(dest, old)), { code: "ENOENT" });
  }
  await assert.rejects(publishBuild(dest, async () => { throw Error("failed build"); }), /failed build/);
  await fs.access(path.join(dest, "web/one.html"));
});

test("root output skips generated chapters for directory and glob discovery", async t => {
  const cfg = { ...await project(t), outDir: "." };
  const chapter = "# Notes\n";
  await fs.mkdir(path.join(cfg.rootDir, "raw"));
  await fs.writeFile(path.join(cfg.rootDir, "notes.md"), chapter);
  await fs.writeFile(path.join(cfg.rootDir, "raw/notes.md"), chapter);
  for (const docs of [".", "**/*.md"]) {
    const result = await compileProject({ ...cfg, docs });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.pages.map(page => page.docId), ["notes"]);
  }
});

test("heading permalinks and footnote previews use the generated targets", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "chapter.md"),
    "# Chapter\n\n## Example $x^2$ {#example}\n\nModel training.[^note]\n\n[^note]: Pretraining only.\n");
  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  const page = result.pages[0];
  const dom = new JSDOM(page.html + '<script id="markc-page-data" type="application/json">{}</script>',
    { url: "http://localhost/chapter.html", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const [link] = doc.querySelectorAll<HTMLAnchorElement>("a.markc-heading-link");
  assert.equal(link.parentElement?.id, "example");
  assert.equal(link.hash, "#example");
  assert.equal(link.tabIndex, 0);
  assert.ok(link.parentElement?.querySelector(".katex"));
  assert.doesNotMatch(result.rawMarkdown.chapter, /markc-heading-link/);

  dom.window.eval(await fs.readFile(new URL("../runtime/bus.js", import.meta.url), "utf8"));
  const marker = doc.querySelector<HTMLAnchorElement>("sup a[data-footnote-ref]")!;
  marker.focus();
  const card = doc.querySelector<HTMLElement>(".markc-hover-card.is-footnote")!;
  assert.equal(card.hidden, false);
  assert.equal(card.textContent?.trim(), "Pretraining only.");
  assert.equal(card.querySelector("[data-footnote-backref]"), null);
  marker.blur();
  assert.equal(card.hidden, true);
});
