import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import katex from "katex";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";

import { compileProject, writeLayer1Outputs } from "../core/compiler.js";
import { outputMarker, publishBuild } from "../core/output.js";
import { parseMarkdown } from "../core/parser.js";
import { algorithmPlugin, defaultPlugins } from "../plugins/index.js";
import { renderStaticSite } from "../web/render-site.js";

async function project(t: TestContext) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-regression-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  return { rootDir, docs: ".", plugins: defaultPlugins() };
}

test("web builds ship both JetBrains Mono faces and the font license", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "code.md"), "# Code\n\n```py\nprint(42)\n```\n");
  const out = path.join(cfg.rootDir, "dist");
  await renderStaticSite(out, await compileProject(cfg), cfg);
  const web = path.join(out, "web");
  const css = await fs.readFile(path.join(web, "theme.css"), "utf8");
  for (const name of ["JetBrainsMono.woff2", "JetBrainsMono-Italic.woff2"]) {
    assert.ok(css.includes(`./fonts/${name}`));
    const font = await fs.readFile(path.join(web, "fonts", name));
    assert.equal(font.toString("ascii", 0, 4), "wOF2");
  }
  assert.match(await fs.readFile(path.join(web, "fonts/JetBrainsMono-OFL.txt"), "utf8"), /SIL Open Font License/);
  assert.match(css, /\.markc-article pre code\s*\{[^}]*font-family:\s*inherit/);
  assert.match(css, /\.markc-article pre\s*\{[^}]*font-size:\s*14px/);
});

test("CJK punctuation next to inline formatting renders in Web and portable GFM", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "cjk.md"), [
    "# CJK", "", "## この**「見出し」**です", "", ":::insight[编译器]",
    "循环的**补偿融合（compensation）**技术。", ":::", "",
    "把*「新法」*和~~旧法（legacy）~~作比较。", "",
    "| 名称 |", "| --- |", "| 앞~~(예전)~~뒤 |", "",
    "`**（代码）**`，字面\\*\\*（星号）\\*\\*，a**(x)**b。",
  ].join("\n"));

  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  const gfm = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeStringify);
  const exported = await gfm.process(result.rawMarkdown.cjk);
  for (const html of [result.pages[0].html, String(exported)]) {
    const doc = JSDOM.fragment(html);
    const body = doc.querySelector("aside p, blockquote p:last-child");
    assert.equal(body?.querySelector("strong")?.textContent, "补偿融合（compensation）");
    assert.equal(body?.textContent, "循环的补偿融合（compensation）技术。");
    assert.equal(doc.querySelector("h2 strong")?.textContent, "「見出し」");
    assert.equal(doc.querySelector("td del")?.textContent, "(예전)");
    assert.equal(doc.querySelector("em")?.textContent, "「新法」");
    assert.equal(doc.querySelector("del")?.textContent, "旧法（legacy）");
    assert.equal(doc.querySelector("code")?.textContent, "**（代码）**");
    assert.ok(doc.textContent?.includes("字面**（星号）**，a**(x)**b。"));
  }
});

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

test("globs exclude output by path, even with same-named source folders and fixed-depth patterns", async t => {
  const cfg = { ...await project(t), outDir: "output" };
  for (const file of ["output/raw/generated.md", "src/output/chapter.md", "src/node_modules/vendor.md"]) {
    const abs = path.join(cfg.rootDir, file);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, "# Example");
  }
  for (const docs of ["**/*.md", "*/*/*.md"]) {
    const result = await compileProject({ ...cfg, docs });
    assert.deepEqual(result.errors, [], docs);
    assert.deepEqual(result.pages.map(page => page.docId), ["chapter"], docs);
  }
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

test("labeled loss curves keep all samples in both web layouts and separate the final readings", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "loss.csv"),
    "x,y,set\n1,7,train\n30,2.46,train\n60,2.160561,train\n0,12.15,valid\n60,2.273159,valid\n");
  await fs.writeFile(path.join(cfg.rootDir, "loss.md"),
    '# Run\n:::chart{id="loss" mark="line" x="x" y="y" series="set" endLabels="true" yScale="log" yLabel="Loss (log scale)" title="Training loss" src="loss.csv"}\n:::\n');

  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  const figure = JSDOM.fragment(result.pages[0].html).querySelector("figure")!;
  assert.equal(figure.firstElementChild?.textContent, "Training loss");
  const layouts = Array.from(figure.querySelectorAll<SVGSVGElement>(".markc-plot-wrap > svg"));
  assert.deepEqual(layouts.map(svg => svg.getAttribute("width")), ["720", "360"]);
  for (const svg of layouts) {
    const samples = svg.querySelectorAll(".markc-line-samples [data-markc-metric]");
    assert.equal(samples.length, 5);
    assert.match(samples[2].getAttribute("data-markc-metric")!, /2\.160561/);
    assert.equal(samples[2].parentElement?.getAttribute("fill-opacity"), "0");
  }

  const raw = new JSDOM(result.rawAssets["assets/charts/loss/loss.svg"], { contentType: "image/svg+xml" });
  const exported = raw.window.document.documentElement;
  assert.equal(exported.querySelector(".markc-line-samples"), null);
  for (const svg of [...layouts, exported]) {
    const lines = Array.from(svg.querySelectorAll('g[aria-label="line"] path'));
    assert.deepEqual(lines.map(line => line.getAttribute("d")!.match(/[ML]/g)!.length), [3, 2]);
    const labels = Array.from(svg.querySelectorAll('g[aria-label="text"] text'));
    assert.deepEqual(labels.map(label => label.textContent?.trim().split(/\s+/)), [["train", "2.16"], ["valid", "2.27"]]);
    const y = (label: Element) => Number(label.getAttribute("transform")?.match(/,([^,)]+)\)/)?.[1]);
    assert.ok(y(labels[0]) - y(labels[1]) >= 15);
  }
});

test("end labels fit long series names and report missing series data", async t => {
  const cfg = await project(t);
  const csv = path.join(cfg.rootDir, "data.csv");
  const name = "validation on the held-out dataset";
  await fs.writeFile(path.join(cfg.rootDir, "chart.md"),
    '# Chart\n:::chart{id="lines" mark="line" endLabels="true" series="split" src="data.csv" x="x" y="y"}\n:::\n');
  await fs.writeFile(csv, `x,y,split\n0,12,${name}\n60,2.27,${name}\n`);
  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  const web = JSDOM.fragment(result.pages[0].html);
  const raw = new JSDOM(result.rawAssets["assets/charts/chart/lines.svg"], { contentType: "image/svg+xml" });
  for (const svg of [...web.querySelectorAll(".markc-plot-wrap > svg"), raw.window.document.documentElement]) {
    const label = svg.querySelector('g[aria-label="text"] text')!;
    assert.match(label.firstChild!.textContent!, /….*2\.27$/);
    assert.equal(label.querySelector("title")?.textContent, `${name}  2.27`);
  }

  for (const [data, diagnostic] of [
    ["x,y\n0,12\n", /missing columns.*series="split"/],
    ["x,y,split\n0,12,\n", /row 2.*value.*split/],
  ] as const) {
    await fs.writeFile(csv, data);
    const invalid = await compileProject(cfg);
    assert.match(invalid.errors[0]?.message ?? "", diagnostic);
  }
});

test("invalid GitHub repository settings produce a configuration diagnostic", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "chapter.md"), "# Chapter");
  for (const githubRepo of ["https://example.com/owner/repo", JSON.parse("42")]) {
    const result = await compileProject({ ...cfg, site: { githubRepo } });
    assert.match(result.errors[0]?.message ?? "", /site\.githubRepo/);
  }
});

test("sync groups link HTML and SVG locally, with independent pointer, focus, and ref navigation", async t => {
  const dom = new JSDOM(`<script id="markc-page-data" type="application/json">{"docId":"doc","symbols":{"doc#target":{"docId":"doc","localId":"target","url":"#target","kind":"code","previewHtml":"Code preview"},"doc#heading":{"docId":"doc","localId":"heading","kind":"heading","previewHtml":"Heading preview"}}}</script>
    <div data-markc-sync-scope>
      <span id="word" tabindex="0" data-markc-sync="position">Position</span>
      <figure class="markc-diagram-fig"><svg>
        <g id="attention" data-markc-sync="attention">
          <g id="query" data-markc-sync="position query" data-markc-ref="doc#target" role="link" tabindex="0"><rect/></g>
          <g id="key" data-markc-sync="position"></g>
          <g id="only-query" data-markc-sync="query"></g>
        </g>
        <g id="mlp" data-markc-sync="ffn"><g id="up" data-markc-sync="up"></g></g>
      </svg></figure>
      <div id="guard" data-markc-sync="aside"><div data-markc-sync-scope><span id="nested" data-markc-sync="position"></span></div></div>
      <math><mi id="math" data-markc-sync="measure">x</mi></math>
      <span id="metric" data-markc-sync="measure" data-markc-metric="Value: 42"></span>
      <span id="section" data-markc-sync="section" data-markc-ref="doc#heading"></span>
    </div>
    <figure class="markc-diagram-fig"><svg><g id="other" data-markc-sync="position"></g></svg></figure>
    <p id="target"></p>`, { url: "http://localhost/doc.html", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const win = dom.window;
  const doc = win.document;
  const byId = (id: string) => doc.getElementById(id)!;
  byId("target").scrollIntoView = () => {};
  win.eval(await fs.readFile(new URL("../runtime/bus.js", import.meta.url), "utf8"));
  const active = () => Array.from(doc.querySelectorAll(".markc-sync-active"), el => el.id);
  function move(type: string, from: Element, to: Element | null = null) {
    from.dispatchEvent(new win.MouseEvent(type, { bubbles: true, relatedTarget: to }));
  }

  byId("word").focus();
  assert.deepEqual(active(), ["word", "query", "key"]); // shared group, no transitive matches
  const muted = (id: string) => byId(id).classList.contains("markc-sync-muted");
  assert.ok(muted("mlp") && !muted("up")); // one opacity for the whole unrelated branch
  assert.ok(!muted("attention") && muted("only-query")); // highlight inside a partly muted branch
  assert.ok(!muted("guard") && !muted("nested")); // leave the nested scope fully visible
  move("pointerover", byId("query").firstElementChild!);
  assert.deepEqual(active(), ["word", "query", "key", "only-query"]);
  byId("query").dispatchEvent(new win.MouseEvent("mouseenter"));
  await new Promise(resolve => setTimeout(resolve, 260));
  const card = doc.querySelector<HTMLElement>(".markc-hover-card")!;
  assert.ok(!card.hidden);
  assert.equal(card.textContent, "Code preview");
  assert.ok(byId("query").classList.contains("markc-sync-active"));
  byId("query").dispatchEvent(new win.MouseEvent("mouseleave"));
  move("pointerout", byId("query"), doc.body);
  assert.deepEqual(active(), ["word", "query", "key"]); // keyboard focus still on the word
  byId("word").blur();
  assert.deepEqual(active(), []);
  assert.equal(doc.querySelector(".markc-sync-muted"), null);

  move("pointerover", byId("metric"));
  byId("metric").dispatchEvent(new win.MouseEvent("mouseenter"));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(active(), ["math", "metric"]);
  assert.ok(!card.hidden);
  assert.equal(card.textContent, "Value: 42");
  byId("metric").dispatchEvent(new win.MouseEvent("mouseleave"));
  move("pointerover", byId("math")); // MathML source can have no dataset
  assert.deepEqual(active(), ["math", "metric"]);
  move("pointerover", byId("section"));
  byId("section").dispatchEvent(new win.MouseEvent("mouseenter"));
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.ok(card.hidden, "a same-page heading still gets a quiet jump");
  assert.deepEqual(active(), ["section"]);

  move("pointerover", byId("nested"));
  assert.deepEqual(active(), ["nested"]);
  move("pointerout", byId("nested"), byId("other"));
  assert.deepEqual(active(), ["other"]);
  byId("word").focus();
  assert.deepEqual(active(), ["word", "query", "key"]);
  byId("word").blur();
  assert.deepEqual(active(), ["other"]); // pointer stayed on the other figure
  move("pointerout", byId("other"));

  const attention = byId("attention");
  const query = byId("query");
  const key = byId("key");
  move("pointerover", query);
  move("pointerout", query, attention);
  assert.ok(active().includes("only-query"), "keep Q while crossing its parent's background");
  move("pointerover", key);
  assert.deepEqual(active(), ["word", "query", "key"], "switch to the next peer on entry");
  move("pointerout", key, attention);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(active(), ["attention"], "staying on the background selects the parent");

  move("pointerout", attention, attention.closest("svg"));
  assert.deepEqual(active(), ["attention"], "keep the parent briefly in an unmarked gap");
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(active(), []);

  byId("query").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  assert.equal(win.location.hash, "#target");
  win.history.replaceState(null, "", "/doc.html");
  byId("query").focus();
  byId("query").dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(win.location.hash, "#target");
});

test("references collapse by default, reveal on cite/hash navigation, and expand for print", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-bib-fold-"));
  await fs.writeFile(
    path.join(dir, "refs.bib"),
    [
      "@article{alpha2024, title={Alpha Paper}, author={A. One}, year={2024}, url={https://example.com/a}}",
      "@article{beta2025, title={Beta Paper}, author={B. Two}, year={2025}}",
    ].join("\n"),
  );
  await fs.writeFile(
    path.join(dir, "doc.md"),
    ["---", "id: doc", "---", "# 标题", "见 :cite[alpha2024] 与 :cite[beta2025]。"].join("\n"),
  );

  const config = {
    rootDir: dir,
    site: { lang: "zh-CN" },
    docs: ["doc.md"],
    bib: "refs.bib",
    plugins: defaultPlugins(),
  };
  const res = await compileProject(config);
  assert.equal(res.errors.length, 0, JSON.stringify(res.errors));
  assert.match(res.rawMarkdown.doc, /## 参考文献/);
  assert.doesNotMatch(res.rawMarkdown.doc, /<details/);

  const out = path.join(dir, "dist");
  await renderStaticSite(out, res, config);
  const html = await fs.readFile(path.join(out, "web", "doc.html"), "utf8");
  const bus = await fs.readFile(path.join(out, "web", "bus.js"), "utf8");
  const css = await fs.readFile(path.join(out, "web", "theme.css"), "utf8");
  assert.match(css, /@media print[\s\S]*\.markc-references-fold::details-content[\s\S]*content-visibility:\s*visible/);

  const dom = new JSDOM(html, { url: "http://example.test/doc.html", runScripts: "outside-only" });
  const win = dom.window;
  const doc = win.document;
  win.Element.prototype.scrollIntoView = () => {};
  win.eval(bus);

  const fold = doc.querySelector<HTMLDetailsElement>("details.markc-references-fold")!;
  assert.ok(fold, "references should be wrapped in a collapsible <details>");
  assert.equal(fold.open, false);
  assert.equal(fold.querySelector(".markc-references-count")?.textContent, "2");

  // Print events temporarily open collapsed references and restore them afterward
  win.dispatchEvent(new win.Event("beforeprint"));
  assert.equal(fold.open, true);
  win.dispatchEvent(new win.Event("afterprint"));
  assert.equal(fold.open, false);

  // Clicking a citation expands references and flashes the target item
  const cites = doc.querySelectorAll<HTMLAnchorElement>("a.markc-cite");
  cites[0].dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  assert.equal(fold.open, true);
  assert.equal(win.location.hash, "#bib-alpha2024");
  assert.ok(doc.getElementById("bib-alpha2024")?.classList.contains("markc-flash"));

  // Switching to another bibliography hash while already open still flashes the newly targeted item
  win.history.replaceState(null, "", "/doc.html#bib-beta2025");
  win.dispatchEvent(new win.HashChangeEvent("hashchange"));
  assert.ok(doc.getElementById("bib-beta2025")?.classList.contains("markc-flash"));

  await fs.rm(dir, { recursive: true, force: true });
});

test("code sub-region and line-range refs highlight visible lines in-place and fall back to HoverCard when off-screen", async t => {
  const cfg = await project(t);
  await fs.writeFile(
    path.join(cfg.rootDir, "sample.py"),
    [
      "# @region: demo",
      "def f(x):",
      "    # @region: prep",
      "    a = x + 1",
      "    b = a * 2",
      "",
      "    # @endregion: prep",
      "    return b",
      "",
      "",
      "# @endregion: demo",
      "",
    ].join("\n"),
  );
  await fs.writeFile(
    path.join(cfg.rootDir, "doc.md"),
    [
      "# Code Ref Demo",
      "",
      '::code[@repo/sample.py#demo]{id="code-demo"}',
      "",
      'Step 1: :ref[prepare]{to="code-demo:prep"}.',
      'Step 2: :ref[finish]{to="code-demo:L3-L4"}.',
    ].join("\n"),
  );

  const config = { ...cfg, repos: { repo: "." } };
  const res = await compileProject(config);
  assert.deepEqual(res.errors, []);

  const out = path.join(cfg.rootDir, "dist");
  await renderStaticSite(out, res, config);
  const html = await fs.readFile(path.join(out, "web", "doc.html"), "utf8");
  const bus = await fs.readFile(path.join(out, "web", "bus.js"), "utf8");

  const dom = new JSDOM(html, { url: "http://example.test/doc.html", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const win = dom.window;
  const doc = win.document;
  win.Element.prototype.scrollIntoView = () => {};
  win.eval(bus);

  const line2 = doc.getElementById("code-demo:L2")!;
  const line3 = doc.getElementById("code-demo:L3")!;
  const line4 = doc.getElementById("code-demo:L4")!;
  assert.ok(line2 && line3 && line4);
  assert.equal(doc.getElementById("code-demo:L6"), null);

  // Mock visible rects inside viewport
  const visibleRect = (top: number) => () => ({
    top, bottom: top + 20, left: 0, right: 300, width: 300, height: 20, x: 0, y: top, toJSON() {},
  });
  line2.getBoundingClientRect = visibleRect(100);
  line3.getBoundingClientRect = visibleRect(120);
  line4.getBoundingClientRect = visibleRect(140);

  const prepRef = doc.querySelector<HTMLAnchorElement>('a[data-markc-ref="doc#code-demo:prep"]')!;
  const rangeRef = doc.querySelector<HTMLAnchorElement>('a[data-markc-ref="doc#code-demo:L3-L4"]')!;
  assert.equal(prepRef.getAttribute("href"), "#code-demo:L2");
  assert.equal(rangeRef.getAttribute("href"), "#code-demo:L3");
  const card = doc.querySelector<HTMLElement>(".markc-hover-card")!;

  // Hovering visible sub-region highlights lines 2 & 3 in-place without opening HoverCard
  prepRef.dispatchEvent(new win.MouseEvent("mouseenter", { bubbles: true }));
  assert.equal(card.hidden, true);
  assert.ok(line2.classList.contains("markc-highlighted"));
  assert.ok(line3.classList.contains("markc-highlighted"));
  assert.ok(!line4.classList.contains("markc-highlighted"));

  prepRef.dispatchEvent(new win.MouseEvent("mouseleave", { bubbles: true }));
  assert.ok(!line2.classList.contains("markc-highlighted"));
  assert.ok(!line3.classList.contains("markc-highlighted"));

  // Hovering visible ad-hoc line range highlights lines 3 & 4 in-place
  rangeRef.dispatchEvent(new win.MouseEvent("mouseenter", { bubbles: true }));
  assert.equal(card.hidden, true);
  assert.ok(line3.classList.contains("markc-highlighted"));
  assert.ok(line4.classList.contains("markc-highlighted"));
  rangeRef.dispatchEvent(new win.MouseEvent("mouseleave", { bubbles: true }));

  // Clicking flashes all lines in the sub-region
  prepRef.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(line2.classList.contains("markc-flash"));
  assert.ok(line3.classList.contains("markc-flash"));
  assert.ok(!line4.classList.contains("markc-flash"));
});

test("algorithm exports to LaTeX aligned by default and optionally to a portable GFM table", async t => {
  const cfg = await project(t);
  await fs.writeFile(
    path.join(cfg.rootDir, "alg.md"),
    [
      "---",
      "id: alg",
      "title: Algorithm Export",
      "---",
      "# Demo",
      "",
      ':::algorithm{id="train-loop" title="Algorithm 1: 大模型训练循环" caption="核心训练步骤"}',
      "```text",
      "Input: 模型 $f_\\theta$，条件 $p(x|y)$ 与 50% 范数 $\\|g\\|_2$",
      "for $t = 1 \\dots T$ do",
      "  Load $(x, y) \\sim \\mathcal{D}$ from HBM_0",
      "  $g \\leftarrow \\nabla_\\theta \\mathcal{L}$",
      "end for",
      "```",
      ":::",
    ].join("\n"),
    "utf8",
  );

  // Default: LaTeX aligned display math
  const alignedResult = await compileProject({ ...cfg, site: { lang: "zh-CN" } });
  assert.equal(alignedResult.errors.length, 0, JSON.stringify(alignedResult.errors));
  const alignedRaw = alignedResult.rawMarkdown["alg"];

  assert.doesNotMatch(alignedRaw, /```text/);
  assert.match(alignedRaw, /\*\*Algorithm 1: 大模型训练循环\*\*/);
  assert.match(alignedRaw, /\$\$\n\\begin\{aligned\}/);
  assert.match(alignedRaw, /1\.\\quad & \\textbf\{Input:\}\\text\{ 模型 \}f_\\theta\\text\{，条件 \}p\(x\|y\)\\text\{ 与 50\\% 范数 \}\\\|g\\\|_2 \\\\/);
  assert.match(alignedRaw, /2\.\\quad & \\textbf\{for\}\\ t = 1 \\dots T\\ \\textbf\{do\} \\\\/);
  assert.match(alignedRaw, /3\.\\quad & \\quad \\textbf\{Load\}\\ \(x, y\) \\sim \\mathcal\{D\}\\text\{ from HBM\\_0\} \\\\/);
  assert.match(alignedRaw, /5\.\\quad & \\textbf\{end for\}\n\\end\{aligned\}\n\$\$/);
  assert.match(alignedRaw, /\*核心训练步骤\*/);

  // Ensure emitted aligned LaTeX compiles cleanly under KaTeX without errors
  const mathBlock = alignedRaw.match(/\$\$\n([\s\S]+?)\n\$\$/)?.[1];
  assert.ok(mathBlock, "expected display math block");
  assert.doesNotThrow(() => katex.renderToString(mathBlock, { displayMode: true, throwOnError: true }));

  // Optional rawFormat: "table"
  const tablePlugins = defaultPlugins().map((p) =>
    p.name === "algorithm" ? algorithmPlugin({ rawFormat: "table" }) : p,
  );
  const zhTableResult = await compileProject({ ...cfg, plugins: tablePlugins, site: { lang: "zh-CN" } });
  assert.equal(zhTableResult.errors.length, 0, JSON.stringify(zhTableResult.errors));
  const rawTable = zhTableResult.rawMarkdown["alg"];

  assert.match(rawTable, /\|\s*\|\s*伪代码\s*\|/);
  assert.match(rawTable, /\|\s*1\s*\|\s*\*\*Input:\*\*\s+模型 \$f_\\theta\$，条件 \$p\(x\\vert y\)\$ 与 50% 范数 \$\\Vert g\\Vert_2\$/);
  assert.match(rawTable, /\|\s*3\s*\|\s*\u2003\*\*Load\*\* \$\(x, y\) \\sim \\mathcal\{D\}\$ from HBM_0/);

  // Round-trip through standard GFM parser: every row stays strictly 2 columns despite math pipes
  const gfmAst = unified().use(remarkParse).use(remarkGfm).parse(rawTable) as any;
  const table = gfmAst.children.find((n: any) => n.type === "table");
  assert.ok(table, "expected a GFM table node in exported Raw Markdown");
  assert.equal(table.children.length, 6, "1 header row + 5 algorithm lines");
  for (const row of table.children) {
    assert.equal(row.children.length, 2, "each algorithm table row must have exactly 2 columns");
  }

  const enTableResult = await compileProject({ ...cfg, plugins: tablePlugins, site: { lang: "en" } });
  assert.equal(enTableResult.errors.length, 0, JSON.stringify(enTableResult.errors));
  assert.match(enTableResult.rawMarkdown["alg"], /\|\s*\|\s*Pseudocode\s*\|/);
});

test("unfenced algorithm preserves math and indentation, separates adjacent math, and respects escaped dollars in math", async t => {
  const cfg = await project(t);
  await fs.writeFile(
    path.join(cfg.rootDir, "unfenced.md"),
    [
      "---",
      "id: unfenced",
      "title: Unfenced Algorithm",
      "---",
      "# Demo",
      "",
      "## Tiling {#tiling-section}",
      "",
      ':::algorithm{id="alg-fa2" title="FlashAttention-2 Forward"}',
      "Input: $Q, K, V \\in \\mathbb{R}^{S \\times D}$",
      "for $i = 1$ to $T_r$ do -> tiling-section",
      "  Compute $S_{ij} = Q_i K_j^{\\mathsf T}$",
      "  $\\alpha$$x$ and $\\text{\\$5} + y$",
      "end for",
      ":::",
    ].join("\n"),
    "utf8",
  );

  const res = await compileProject(cfg);
  assert.equal(res.errors.length, 0, JSON.stringify(res.errors));

  // Web HTML preserves indentation, math rendering, and trailing section link
  const html = res.pages[0].html;
  assert.match(html, /id="alg-fa2:L2"[^>]*data-markc-ref="unfenced#tiling-section"/);
  assert.match(html, /id="alg-fa2:L3"[\s\S]*?padding-left:18px[\s\S]*?class="markc-alg-kw">Compute<\/span>[\s\S]*?class="katex"/);
  assert.match(html, /id="alg-fa2:L4"[\s\S]*?padding-left:18px[\s\S]*?\$5/);

  // Raw Markdown aligned output preserves math, indent, separated adjacent math, and escaped \$
  const raw = res.rawMarkdown["unfenced"];
  assert.match(raw, /1\.\\quad & \\textbf\{Input:\}\\ Q, K, V \\in \\mathbb\{R\}\^\{S \\times D\} \\\\/);
  assert.match(raw, /2\.\\quad & \\textbf\{for\}\\ i = 1\\text\{ to \}T_r\\ \\textbf\{do\} \\\\/);
  assert.match(raw, /3\.\\quad & \\quad \\textbf\{Compute\}\\ S_\{ij\} = Q_i K_j\^\{\\mathsf T\} \\\\/);
  assert.match(raw, /4\.\\quad & \\quad \\alpha x\\text\{ and \}\\text\{\\\$5\} \+ y \\\\/);
  assert.doesNotMatch(raw, /\\alphax/);

  const mathBlock = raw.match(/\$\$\n([\s\S]+?)\n\$\$/)?.[1];
  assert.ok(mathBlock, "expected display math block");
  assert.doesNotThrow(() => katex.renderToString(mathBlock, { displayMode: true, throwOnError: true }));
});

test("code-ref collapses doubled blank lines around interior @region/@endregion markers", async t => {
  const cfg = await project(t);
  await fs.writeFile(
    path.join(cfg.rootDir, "demo.py"),
    [
      "# @region: outer",
      "# @region: first",
      "class A:",
      "    pass",
      "",
      "",
      "# @endregion: first",
      "",
      "",
      "# @region: second",
      "class B:",
      "    pass",
      "",
      "",
      "# @endregion: second",
      "# @endregion: outer",
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(cfg.rootDir, "doc.md"),
    [
      "---",
      "id: doc",
      "title: Demo",
      "---",
      "# Demo",
      "",
      '::code[@repo/demo.py#outer]{id="code-demo"}',
      "",
      'See :ref[A]{to="code-demo:first"} and :ref[B]{to="code-demo:second"}.',
      "",
    ].join("\n"),
    "utf8",
  );

  const res = await compileProject({ ...cfg, repos: { repo: cfg.rootDir } });
  assert.deepEqual(res.errors, []);

  // Raw markdown should have at most 2 blank lines between class A and class B (never 4)
  assert.equal(
    res.rawMarkdown.doc.includes("class A:\n    pass\n\n\nclass B:\n    pass"),
    true,
    res.rawMarkdown.doc,
  );
  assert.equal(
    res.rawMarkdown.doc.includes("\n\n\n\n"),
    false,
    res.rawMarkdown.doc,
  );

  // Sub-region symbols should point cleanly to lines 1-2 (A) and 5-6 (B)
  const frag = JSDOM.fragment(res.pages[0].html);
  const firstRef = frag.querySelector<HTMLAnchorElement>('a[data-markc-ref="doc#code-demo:first"]')!;
  const secondRef = frag.querySelector<HTMLAnchorElement>('a[data-markc-ref="doc#code-demo:second"]')!;
  assert.equal(firstRef.getAttribute("href"), "#code-demo:L1");
  assert.equal(secondRef.getAttribute("href"), "#code-demo:L5");
});

test("figure refs highlight in place, isolate SVG previews and open static lightboxes before navigation", async t => {
  const cfg = await project(t);
  await fs.mkdir(path.join(cfg.rootDir, "assets"), { recursive: true });
  await fs.writeFile(
    path.join(cfg.rootDir, "assets/fig.svg"),
    '<svg id="plot" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><style>#plot #inner-box {fill: blue}</style><rect id="inner-box" width="100" height="40"/></svg>\n',
    "utf8",
  );
  await fs.writeFile(
    path.join(cfg.rootDir, "assets/w.js"),
    "export default function() {}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(cfg.rootDir, "doc.md"),
    [
      "---",
      "id: doc",
      "title: Figures",
      "---",
      "# Figures",
      "",
      '::diagram[assets/fig.svg]{id="fig-diag" title="Diagram A"}',
      "",
      '::widget[assets/w.js]{id="fig-wid" fallback="assets/fig.svg" alt="Widget B"}',
      "",
      'See :ref[上图 A]{to="fig-diag"} and :ref[上图 B]{to="fig-wid"}.',
      "",
    ].join("\n"),
    "utf8",
  );

  const res = await compileProject(cfg);
  assert.deepEqual(res.errors, []);

  const page = res.pages[0];
  assert.equal(page.symbols["doc#fig-diag"]?.kind, "figure");
  assert.equal(page.symbols["doc#fig-wid"]?.kind, "figure");
  const dom = new JSDOM(
    `<!doctype html><html><body>${page.html}<script id="markc-page-data" type="application/json">${JSON.stringify({
      docId: page.docId,
      symbols: page.symbols,
    })}</script></body></html>`,
    { url: "https://example.test/doc.html", runScripts: "outside-only" },
  );
  const win = dom.window;
  t.after(() => win.close());
  // jsdom has no modal dialog implementation.
  win.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  win.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new win.Event("close"));
  };
  const doc = win.document;
  (win as any).innerHeight = 800;
  (win as any).innerWidth = 1200;
  (win as any).CSS = { escape: (s: string) => s.replace(/([^a-zA-Z0-9_-])/g, "\\$1") };

  const busSrc = await fs.readFile(new URL("../runtime/bus.js", import.meta.url), "utf8");
  win.eval(busSrc);

  const diagFig = doc.getElementById("fig-diag")!;
  const widFig = doc.getElementById("fig-wid")!;
  diagFig.scrollIntoView = () => {};
  widFig.scrollIntoView = () => {};

  const diagRef = doc.querySelector<HTMLAnchorElement>('a[data-markc-ref="doc#fig-diag"]')!;
  const widRef = doc.querySelector<HTMLAnchorElement>('a[data-markc-ref="doc#fig-wid"]')!;
  const card = doc.querySelector<HTMLElement>(".markc-hover-card")!;

  // 1. Visible diagram -> in-place highlight without popping HoverCard
  diagFig.getBoundingClientRect = () =>
    ({ top: 100, bottom: 320, left: 40, right: 640, width: 600, height: 220, x: 40, y: 100, toJSON() {} }) as DOMRect;
  diagRef.dispatchEvent(new win.MouseEvent("mouseenter", { bubbles: true }));
  assert.equal(card.hidden, true);
  assert.ok(diagFig.classList.contains("markc-highlighted"));
  diagRef.dispatchEvent(new win.MouseEvent("mouseleave", { bubbles: true }));
  assert.ok(!diagFig.classList.contains("markc-highlighted"));

  // 2. Scrolled off-screen diagram -> pops .is-figure HoverCard with isolated SVG identifiers
  diagFig.getBoundingClientRect = () =>
    ({ top: -500, bottom: -280, left: 40, right: 640, width: 600, height: 220, x: 40, y: -500, toJSON() {} }) as DOMRect;
  diagRef.dispatchEvent(new win.MouseEvent("mouseenter", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(card.hidden, false);
  assert.ok(card.classList.contains("is-figure"));
  const shadow = card.querySelector(".markc-card-figure")!.shadowRoot!;
  assert.ok(shadow.querySelector("svg#plot #inner-box"));
  assert.equal(doc.querySelectorAll("#inner-box").length, 1);
  assert.equal(card.querySelector("#inner-box"), null);
  diagRef.dispatchEvent(new win.MouseEvent("mouseleave", { bubbles: true }));

  // 3. Scrolled off-screen widget -> pops .is-figure HoverCard with fallback <img>
  widFig.getBoundingClientRect = () =>
    ({ top: -500, bottom: -280, left: 40, right: 640, width: 600, height: 220, x: 40, y: -500, toJSON() {} }) as DOMRect;
  widRef.dispatchEvent(new win.MouseEvent("mouseenter", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(card.hidden, false);
  assert.ok(card.classList.contains("is-figure"));
  assert.equal(card.querySelector(".markc-card-figure img")?.getAttribute("src"), "assets/fig.svg");

  // 4. A plain click opens a static preview without changing the hash.
  diagRef.click();
  const dialog = doc.querySelector("dialog[open]")!;
  assert.ok(dialog.querySelector(".markc-card-figure")!.shadowRoot!.querySelector("svg#plot"));
  assert.equal(card.hidden, true);
  dialog.querySelector("button")!.click();
  assert.equal(win.location.hash, "");
  assert.equal(doc.querySelector("dialog[open]"), null);

  // 5. The widget uses its fallback. Only the explicit jump flashes the original.
  widRef.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  assert.equal(doc.querySelector("dialog img")?.getAttribute("src"), "assets/fig.svg");
  assert.equal(doc.querySelector("dialog [data-markc-widget]"), null);
  assert.equal(win.location.hash, "");
  doc.querySelector<HTMLAnchorElement>("dialog a")!.click();
  assert.equal(win.location.hash, "#fig-wid");
  assert.ok(widFig.classList.contains("markc-flash"));
});

test("local and cross-page figure refs have Raw anchors and cross-page hashes flash", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "plot.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await fs.writeFile(path.join(cfg.rootDir, "w.js"), "");
  await fs.writeFile(path.join(cfg.rootDir, "a.md"), '# A\n\n:ref[plot]{to="b#fig"}');
  await fs.writeFile(path.join(cfg.rootDir, "b.md"), [
    "# B",
    '::diagram[plot.svg]{id="fig"}',
    '::widget[w.js]{id="demo" fallback="plot.svg"}',
    '::widget[w.js]{id="no-img" title="Live demo"}',
    ':ref[demo] :ref[no-img]',
  ].join("\n\n"));
  const res = await compileProject(cfg);
  assert.deepEqual(res.errors, []);
  assert.ok(res.rawMarkdown.a.includes("(b.md#fig)"));
  for (const id of ["fig", "demo", "no-img"]) {
    assert.ok(res.rawMarkdown.b.includes(`<a id="${id}"></a>`));
  }
  assert.ok(res.rawMarkdown.b.includes("(#demo)"));
  assert.equal(res.rawMarkdown.b.match(/!\[plot\]\(plot.svg\)/g)?.length, 2);
  const [a, b] = res.pages;
  assert.ok(a.html.includes('href="b.html#fig"'));
  // No local reference to #fig on page B: navigation must also work without a symbol there.
  const dom = new JSDOM(`${b.html}<script type="application/json" id="markc-page-data">${JSON.stringify({
    docId: b.docId, symbols: b.symbols,
  })}</script>`, { url: "https://example.test/b.html#fig", runScripts: "outside-only" });
  const win = dom.window;
  t.after(() => win.close());
  const fig = win.document.getElementById("fig")!;
  let scrolled = false;
  fig.scrollIntoView = () => { scrolled = true; };
  win.eval(await fs.readFile(new URL("../runtime/bus.js", import.meta.url), "utf8"));
  assert.ok(scrolled);
  assert.ok(fig.classList.contains("markc-flash"));
  const bare = win.document.getElementById("no-img")!;
  bare.scrollIntoView = () => {};
  win.document.querySelector<HTMLAnchorElement>('a[href="#no-img"]')!.click();
  assert.equal(win.location.hash, "#no-img");
  assert.equal(win.document.querySelector("dialog"), null);
});

test("publication protects inputs and unowned directories, even after a previous build", async t => {
  const cfg = { ...await project(t), docs: "intro.md", outDir: "." };
  const web = path.join(cfg.rootDir, "web");
  await fs.writeFile(path.join(cfg.rootDir, "intro.md"), "# Chapter");
  await fs.mkdir(web);
  const source = path.join(web, "source.md");
  await fs.writeFile(source, "# Original");
  const conflict = await compileProject({ ...cfg, docs: "web/source.md" });
  assert.match(conflict.errors[0].message, /overlaps input.*source\.md/);

  async function build() {
    const result = await compileProject(cfg);
    assert.deepEqual(result.errors, []);
    await publishBuild(cfg.rootDir, async stage => {
      await writeLayer1Outputs(stage, result, cfg);
      await renderStaticSite(stage, result, cfg);
    });
  }
  await assert.rejects(build(), /without markc ownership/);
  assert.equal(await fs.readFile(source, "utf8"), "# Original");
  await assert.rejects(fs.access(path.join(cfg.rootDir, "ir")));
  await fs.unlink(source);
  await build();

  // Simulate an existing build created before ownership markers.
  for (const name of ["ir", "raw", "web"]) {
    await fs.unlink(path.join(cfg.rootDir, name, outputMarker));
  }
  await fs.writeFile(path.join(web, "old.txt"), "keep");
  await build();
  await build();
  const backups = (await fs.readdir(cfg.rootDir)).filter(name => name.startsWith(".markc-build-"));
  assert.equal(backups.length, 1);
  assert.equal(await fs.readFile(path.join(cfg.rootDir, backups[0], "previous-web/old.txt"), "utf8"), "keep");
  const zip = await fs.readFile(path.join(web, "markdown.zip"));
  assert.equal(zip.includes(outputMarker), false);

  await fs.writeFile(path.join(web, "lib.py"), "answer = 42");
  await fs.writeFile(path.join(cfg.rootDir, "intro.md"), "::code[@src/web/lib.py]");
  const marked = await compileProject({ ...cfg, repos: { src: "." } });
  assert.match(marked.errors[0].message, /overlaps input.*lib\.py/);
});

test("chart columns are checked before inferring categories or grouping points", async t => {
  const cfg = await project(t);
  const md = path.join(cfg.rootDir, "chart.md");
  const csv = path.join(cfg.rootDir, "steps.csv");
  await fs.writeFile(csv, "time,loss,split\n1,8,train\n1,7,valid\n20,2,train\n20,3,valid\n");
  const chart = async (attrs: string) => {
    await fs.writeFile(md, `:::chart{mark="line" src="steps.csv" ${attrs}}\n:::\n`);
    return compileProject(cfg);
  };
  for (const attrs of ['x="minute" y="loss"', 'x="time" y="loss" series="series"',
    'x="time" y="loss" facet="panel"', 'x="time" y="loss" target="ref"', 'x="time" y="value"']) {
    const result = await chart(attrs);
    assert.match(result.errors[0].message, /steps\.csv.*missing columns/);
    assert.equal(result.pages.length, 0);
  }
  const valid = await chart('x="time" y="loss" series="split"');
  assert.deepEqual(valid.errors, []);
  assert.equal(JSDOM.fragment(valid.pages[0].html).querySelectorAll("[data-markc-metric]").length, 4);
  await fs.writeFile(csv, "time,loss\n,0\n1,2\n");
  assert.match((await chart('x="time" y="loss"')).errors[0].message, /row 2.*time/);
});

test("source-relative assets survive flattened output and standalone widget files are shipped", async t => {
  const cfg = { ...await project(t), docs: "chapters", assets: "assets", site: { favicon: "icon.svg" } };
  const out = path.join(cfg.rootDir, "dist");
  await fs.mkdir(path.join(cfg.rootDir, "assets"));
  await fs.mkdir(path.join(cfg.rootDir, "chapters"));
  for (const name of ["assets/plot 1.svg", "icon.svg", "chapters/local.svg"]) {
    await fs.writeFile(path.join(cfg.rootDir, name), "<svg/>");
  }
  await fs.writeFile(path.join(cfg.rootDir, "assets/file.csv"), "data");
  await fs.writeFile(path.join(cfg.rootDir, "demo.js"), "// script");
  const intro = path.join(cfg.rootDir, "chapters/intro.md");
  await fs.writeFile(intro, [
    "# Intro", "![plot](../assets/plot%201.svg?q=1#plot)", "[data](../assets/file.csv)",
    "![local][fig]", "[fig]: local.svg", "![old](assets/plot%201.svg)",
    "::diagram[icon.svg]", '::widget[demo.js]{fallback="icon.svg"}',
  ].join("\n\n"));
  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  await writeLayer1Outputs(out, result, cfg);
  await renderStaticSite(out, result, cfg);
  for (const output of ["web", "raw"]) {
    for (const name of ["assets/plot 1.svg", "assets/file.csv", "chapters/local.svg", "icon.svg"]) {
      await fs.access(path.join(out, output, name));
    }
  }
  await fs.access(path.join(out, "web/demo.js"));
  await assert.rejects(fs.access(path.join(out, "raw/demo.js")));
  for (const body of [result.pages[0].html, result.rawMarkdown.intro]) {
    assert.ok(body.includes("assets/plot%201.svg?q=1#plot"));
    assert.ok(body.includes("chapters/local.svg"));
    assert.ok(body.includes("assets/file.csv"));
    assert.ok(!body.includes("../assets/"));
  }
  await fs.writeFile(intro, "![broken](missing.png)\n\n[bad](#typo)");
  assert.match((await compileProject(cfg)).errors[0].message, /missing.png/);
  await fs.writeFile(path.join(cfg.rootDir, "private.txt"), "private");
  await fs.writeFile(intro, "![invalid](../private.txt)");
  assert.match((await compileProject(cfg)).errors[0].message, /Unknown image type/);
  await fs.writeFile(intro, "[bad](#typo)");
  assert.match((await compileProject(cfg)).errors[0].message, /Unknown anchor.*typo/);
});

test("Markdown and :ref resolve code regions and ranges to physical Web or Raw anchors", async t => {
  const cfg = { ...await project(t), repos: { src: "." } };
  await fs.writeFile(path.join(cfg.rootDir, "demo.py"),
    "x = 0\n# @region: method\ndef main():\n    pass\n# @endregion: method\n");
  await fs.writeFile(path.join(cfg.rootDir, "code.md"), "# Code\n\n::code[@src/demo.py]{#src}");
  await fs.writeFile(path.join(cfg.rootDir, "intro.md"), [
    "[method](code.md?lang=zh#src:method)", "[lines](code.md#src:L2-L3)",
    ':ref[method]{to="code#src:method"}', ':ref[range]{to="code#src:L2-L3"}',
  ].join("\n\n"));
  for (const baseUrl of [undefined, "https://book.example.org/"]) {
    const result = await compileProject({ ...cfg, baseUrl });
    assert.deepEqual(result.errors, []);
    const page = result.pages.find(p => p.docId === "intro")!;
    const links = [...JSDOM.fragment(page.html).querySelectorAll("a")].map(a => a.getAttribute("href"));
    assert.deepEqual(links, ["code.html?lang=zh#src:L2", ...Array(3).fill("code.html#src:L2")]);
    const prefix = baseUrl ? baseUrl + "code.html" : "code.md";
    const hash = baseUrl ? "#src:L2" : "#src";
    const raw = result.rawMarkdown.intro;
    assert.ok(raw.includes(`(${prefix}?lang=zh${hash})`));
    assert.equal(raw.split(`(${prefix}${hash})`).length - 1, 3);
  }
});

test("Raw callout titles retain inline math, code and links as Markdown nodes", async t => {
  const cfg = await project(t);
  await fs.writeFile(path.join(cfg.rootDir, "note.md"), [
    "# Topic {#topic}", "", ":::note[为什么 $k_t$ 要做 $L_2$ 归一化？看 `dim=0` 和 [这里](#topic)]",
    "Body", ":::",
  ].join("\n"));
  const result = await compileProject(cfg);
  assert.deepEqual(result.errors, []);
  const ast = parseMarkdown(result.rawMarkdown.note);
  const math: string[] = [];
  visit(ast, "inlineMath", (node: any) => { math.push(node.value); });
  assert.deepEqual(math, ["k_t", "L_2"]);
  assert.ok(result.rawMarkdown.note.includes("`dim=0`"));
  assert.ok(result.rawMarkdown.note.includes("[这里](#topic)"));
});
