import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";

import { compileProject } from "../core/compiler.js";
import { defaultPlugins } from "../plugins/index.js";
import { renderStaticSite } from "../web/render-site.js";

async function tmpProject(t: TestContext) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-slides-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  return rootDir;
}

test("compiles slides with multi-child columns, in-column ::pause, unified bus.js onReveal, and synced state", async (t) => {
  const rootDir = await tmpProject(t);
  await fs.mkdir(path.join(rootDir, "assets"), { recursive: true });
  await fs.writeFile(
    path.join(rootDir, "assets", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
    "utf8",
  );
  await fs.writeFile(
    path.join(rootDir, "refs.bib"),
    [
      "@inproceedings{dao2023fa2,",
      "  title = {FlashAttention-2: Faster Attention with Better Parallelism and Work Partitioning},",
      "  author = {Tri Dao},",
      "  booktitle = {ICLR},",
      "  year = {2024},",
      "}",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(rootDir, "deck.md"),
    [
      "---",
      "id: deck",
      "title: FlashAttention 导读",
      "layout: slides",
      "subtitle: 从 IO 复杂度出发理解算子融合",
      "author:",
      "  name: Qi Zhan",
      "  url: https://github.com/Qi-Zhan",
      "date: 2026-12-19",
      "affiliations:",
      "  - name: AI Infra Lab",
      "    logo: assets/logo.svg",
      "---",
      "",
      "# FlashAttention-2",
      "",
      "---",
      "",
      "## 核心洞察 {#insight}",
      "",
      "第一条要点：参考 :cite[dao2023fa2]，并跳到本页未展开的 :ref[进阶要点]{to=\"hidden-point\"}。",
      "",
      "::pause",
      "",
      "### 进阶要点 {#hidden-point}",
      "",
      "第二条逐步显现的要点：$\\alpha = e^{m - m'}$。",
      "",
      "***",
      "",
      "页内普通分割线后的文字。",
      "",
      ":::notes",
      "提醒听众注意 SRAM 与 HBM 的带宽差。",
      ":::",
      "",
      "---",
      "",
      "## 两栏对比与栏内步进",
      "",
      "::columns{ratio=\"3:2\"}",
      "### 左栏标题",
      "",
      "左栏首段。",
      "",
      "::pause",
      "",
      "左栏步进内容。",
      "::col",
      "### 右栏标题",
      "",
      "- 右栏要点一",
      "- 右栏要点二",
      "::endcolumns",
      "",
      "---",
      "",
      "## 算法联动跳转",
      "",
      ":::algorithm{id=\"alg-jump\" title=\"Algorithm 1: Jump Test\"}",
      "```text",
      "Load Q from HBM -> insight",
      "return O",
      "```",
      ":::",
      "",
      "---",
      "",
      "::slide{layout=\"center\"}",
      "",
      "> 谢谢观看！",
    ].join("\n"),
    "utf8",
  );

  const config = {
    rootDir,
    docs: ["deck.md"],
    bib: "refs.bib",
    assets: "assets",
    site: { title: "AI Infra Slides", lang: "zh-CN" },
    plugins: defaultPlugins(),
  };

  const res = await compileProject(config);
  assert.deepEqual(res.errors, []);
  assert.equal(res.pages.length, 1);
  assert.equal(res.pages[0].layout, "slides");

  const meta = res.pages[0].widgets["slides"] as { count: number; hasNotes: boolean };
  assert.equal(meta.count, 6, "5 authored slides + 1 auto-generated References slide");
  assert.equal(meta.hasNotes, true);

  // Raw Markdown cleanly unwraps columns, strips ::pause/::slide, and keeps notes as blockquote
  const raw = res.rawMarkdown["deck"];
  assert.doesNotMatch(raw, /::pause|::slide|::columns|::col|::endcolumns|:::notes/);
  assert.match(raw, />\s*\*\*讲稿备注\*\*/);
  assert.match(raw, /提醒听众注意 SRAM 与 HBM 的带宽差/);

  // Render static site and verify slides shell + interactive JS runtime in JSDOM
  const outDir = path.join(rootDir, "dist");
  await renderStaticSite(outDir, res, config);

  const html = await fs.readFile(path.join(outDir, "web", "index.html"), "utf8");
  const slidesJs = await fs.readFile(path.join(outDir, "web", "slides.js"), "utf8");
  const busJs = await fs.readFile(path.join(outDir, "web", "bus.js"), "utf8");
  await fs.access(path.join(outDir, "web", "slides.css"));
  await fs.access(path.join(outDir, "web", "assets", "logo.svg"));

  const dom = new JSDOM(html, {
    url: "http://example.test/index.html",
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  const win = dom.window;
  const doc = win.document;
  win.Element.prototype.scrollIntoView = () => {};
  win.requestAnimationFrame = (cb) => {
    cb(0);
    return 0;
  };
  win.eval(busJs);
  win.eval(slidesJs);

  const slides = Array.from(doc.querySelectorAll(".markc-slide"));
  assert.equal(slides.length, 6);
  assert.ok(slides[0].classList.contains("is-cover"));
  assert.ok(slides[0].classList.contains("is-active"));
  assert.ok(slides[0].querySelector(".markc-slide-aff-logo"));
  assert.ok(slides[1].classList.contains("is-content"));
  assert.ok(slides[1].querySelector("hr"), "*** stays an in-slide <hr>");

  // Regression check #1: multi-child columns stay strictly 2 `.markc-col` elements,
  // and `::pause` inside the left column wraps its subsequent content inside that column.
  const colsWrap = slides[2].querySelector(".markc-columns")!;
  assert.ok(colsWrap.getAttribute("style")?.includes("minmax(0, 3fr) minmax(0, 2fr)"));
  const cols = Array.from(colsWrap.querySelectorAll(":scope > .markc-col"));
  assert.equal(cols.length, 2, "2-column layout must produce strictly 2 .markc-col children");
  assert.ok(cols[0].querySelector("h3")?.textContent?.includes("左栏标题"));
  const colStep = cols[0].querySelector(".markc-step")!;
  assert.ok(colStep, "::pause inside a column must produce a .markc-step inside that column");
  assert.match(colStep.textContent ?? "", /左栏步进内容/);
  assert.ok(cols[1].querySelector("ul"), "right column keeps its list intact");

  assert.ok(slides[4].classList.contains("is-center"));
  assert.ok(slides[5].classList.contains("is-references"));
  assert.ok(slides[5].querySelector("details.markc-references-fold")?.hasAttribute("open"));

  const counter = doc.getElementById("markc-slide-counter")!;
  assert.equal(counter.textContent, "1 / 6");

  // Regression check #2a: clicking an algorithm line (not an `<a>`) jumps to target slide via bus.js onReveal
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "4", bubbles: true }));
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(counter.textContent, "4 / 6");
  const algLine = slides[3].querySelector<HTMLElement>('.markc-alg-line[data-markc-ref="deck#insight"]')!;
  assert.ok(algLine);
  algLine.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  assert.equal(counter.textContent, "2 / 6", "clicking algorithm line must jump to slide 2");
  assert.ok(slides[1].classList.contains("is-active"));

  // Regression check #2b: clicking a :ref pointing to an unrevealed ::pause step on the SAME slide reveals that step
  const hiddenStep = slides[1].querySelector(".markc-step")!;
  assert.ok(!hiddenStep.classList.contains("is-revealed"));
  const inSlideRef = slides[1].querySelector<HTMLAnchorElement>('a[data-markc-ref="deck#hidden-point"]')!;
  inSlideRef.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(hiddenStep.classList.contains("is-revealed"), "bus.js onReveal must reveal ::pause step");

  // Regression check #3: opening overview, pressing ArrowRight, then Escape keeps URL hash synced
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "o", bubbles: true }));
  assert.ok(doc.body.classList.contains("is-overview"));
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.ok(!doc.body.classList.contains("is-overview"));
  assert.equal(counter.textContent, "3 / 6");
  assert.equal(win.location.hash, "#3", "closing overview after ArrowRight must keep hash synced");

  // Verify in-column ::pause reveal on slide 3
  assert.ok(!colStep.classList.contains("is-revealed"));
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.ok(colStep.classList.contains("is-revealed"));
  assert.equal(win.location.hash, "#3.1");

  // Shift+ArrowRight skips straight to slide 4, `v` toggles handout mode, `?` opens help
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
  assert.equal(counter.textContent, "4 / 6");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "v", bubbles: true }));
  assert.equal(doc.body.getAttribute("data-slide-view"), "read");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "v", bubbles: true }));
  assert.equal(doc.body.getAttribute("data-slide-view"), "present");
  const helpModal = doc.getElementById("markc-help-modal")!;
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "?", bubbles: true }));
  assert.equal(helpModal.hidden, false);
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(helpModal.hidden, true);
});

test("supports mixed docs and slides, columnsPlugin in regular docs, and validates layout + missing slidesPlugin", async (t) => {
  const rootDir = await tmpProject(t);
  await fs.writeFile(
    path.join(rootDir, "article.md"),
    [
      "---",
      "id: article",
      "title: 正文章节",
      "---",
      "# 正文章节",
      "",
      "::columns{ratio=\"2:1\"}",
      "::col",
      "## 左栏",
      "",
      "左栏正文。",
      "::col",
      "## 右栏",
      "",
      "右栏正文。",
      "::endcolumns",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(rootDir, "talk.md"),
    [
      "---",
      "id: talk",
      "title: 配套幻灯片",
      "layout: slides",
      "---",
      "# 配套幻灯片",
      "",
      "---",
      "",
      "## 第二页",
      "内容。",
    ].join("\n"),
    "utf8",
  );

  const config = {
    rootDir,
    docs: ["article.md", "talk.md"],
    site: { title: "Mixed Site", lang: "zh-CN" },
    plugins: defaultPlugins(),
  };

  const res = await compileProject(config);
  assert.deepEqual(res.errors, []);
  assert.equal(res.pages[0].layout, undefined);
  assert.equal(res.pages[1].layout, "slides");

  // Verify regular doc multi-child columns also stay strictly 2 `.markc-col` elements
  const articleDom = new JSDOM(res.pages[0].html);
  const articleCols = articleDom.window.document.querySelectorAll(".markc-columns > .markc-col");
  assert.equal(articleCols.length, 2);

  const outDir = path.join(rootDir, "dist");
  await renderStaticSite(outDir, res, config);
  const indexHtml = await fs.readFile(path.join(outDir, "web", "index.html"), "utf8");
  assert.match(indexHtml, /markc-index-badge">SLIDES<\/span>/);
  const talkHtml = await fs.readFile(path.join(outDir, "web", "talk.html"), "utf8");
  assert.match(talkHtml, /class="markc-slides-home"/);

  // Invalid layout reports a compiler error
  await fs.writeFile(
    path.join(rootDir, "bad.md"),
    ["---", "id: bad", "layout: keynote", "---", "# Bad"].join("\n"),
    "utf8",
  );
  const badRes = await compileProject({ ...config, docs: ["bad.md"] });
  assert.ok(badRes.errors.some((e) => e.plugin === "compiler" && e.message.includes("Invalid layout")));

  // Missing slidesPlugin when layout: slides reports a compiler error
  const noSlidesPlugins = defaultPlugins().filter((p) => p.name !== "slides");
  const missingPluginRes = await compileProject({ ...config, docs: ["talk.md"], plugins: noSlidesPlugins });
  assert.ok(
    missingPluginRes.errors.some((e) => e.plugin === "compiler" && e.message.includes("slidesPlugin() is not registered")),
  );
});

test("flat document columns preserve semantic blocks, column classes and literal code", async t => {
  const rootDir = await tmpProject(t);
  await fs.writeFile(path.join(rootDir, "article.md"), [
    "# Article", "", '::columns{ratio="11:9" gap="24px" class="comparison"}',
    '::col{class="left"}', ":::algorithm{#alg}", "Load Q", ":::", "",
    "```markdown", ":::tip", "::col", ":::", "```", "",
    '::col{class="right"}', ":::tip[Hint]", "Keep this tip.", ":::",
    ':::chart{src="data.csv"}', ":::", "::endcolumns", "", "Full width.", "",
    ":::fold[Details]", "::columns", "First", "::col", "Second", "::endcolumns", ":::",
  ].join("\n"));
  await fs.writeFile(path.join(rootDir, "data.csv"), "step,tflops\n0,1\n1,2\n");
  const result = await compileProject({ rootDir, docs: "article.md", plugins: defaultPlugins() });
  assert.deepEqual(result.errors, []);
  const doc = JSDOM.fragment(result.pages[0].html);
  const grid = doc.querySelector(".markc-columns.comparison")!;
  assert.equal(grid.getAttribute("style"), "grid-template-columns:minmax(0, 11fr) minmax(0, 9fr);--markc-col-gap:24px");
  assert.equal(grid.children.length, 2);
  assert.ok(grid.querySelector(".markc-col.left .markc-algorithm"));
  assert.match(grid.querySelector(".left pre")!.textContent!, /:::tip\s+::col\s+:::/);
  assert.ok(grid.querySelector(".markc-col.right .markc-callout"));
  assert.ok(grid.querySelector(".right [data-widget-type]"));
  assert.equal(grid.nextElementSibling?.textContent, "Full width.");
  assert.equal(doc.querySelectorAll("details .markc-columns > .markc-col").length, 2);
  const raw = result.rawMarkdown.article;
  assert.match(raw, /```markdown\n:::tip\n::col\n:::\n```/);
  assert.doesNotMatch(raw.replace(/```markdown[\s\S]*?```/, ""), /^::(?:columns|col|endcolumns)\b/m);
  assert.match(raw, /\\textbf\{Load\}\\text\{ Q\}[\s\S]*Keep this tip[\s\S]*Full width[\s\S]*First[\s\S]*Second/);
});

test("slide shorthand keeps the header, page boundaries, references and interactive column content", async t => {
  const rootDir = await tmpProject(t);
  await fs.writeFile(path.join(rootDir, "refs.bib"), "@article{paper, title={Example}}");
  await fs.writeFile(path.join(rootDir, "deck.md"), [
    "# Cover {#start}", "", "---", "",
    '::slide{class="before"}', "## Compare", '::slide{class="after"}',
    ":::algorithm{#alg}", "Load Q -> start", ":::", "", "***", "", "___", "",
    '::col{ratio="3:2" gap="2rem" class="right"}', "Second", "::pause", "Answer",
    ":::notes", "Speaker cue", ":::", '::slide{class="tail" layout="content"}',
    "", "---", "", "## More", "", "Intro", "::columns", "A", "::col", "B", "::endcolumns",
    "Full width.", "::columns", "C", "::col", "D :cite[paper]",
  ].join("\n"));
  const config = {
    rootDir, docs: "deck.md", bib: "refs.bib", site: { layout: "slides" as const }, plugins: defaultPlugins(),
  };
  const result = await compileProject(config);
  assert.deepEqual(result.errors, []);
  const doc = JSDOM.fragment(result.pages[0].html);
  const slides = doc.querySelectorAll(".markc-slide");
  assert.equal(slides.length, 4);
  assert.ok(slides[1].matches(".before.after.tail"));
  assert.equal(slides[1].querySelector(".markc-slide-head h2")?.textContent, "Compare");
  const body = slides[1].querySelector(".markc-slide-body")!;
  assert.equal(body.children.length, 1);
  const grid = body.firstElementChild!;
  assert.equal(grid.className, "markc-columns");
  assert.equal(grid.getAttribute("style"), "grid-template-columns:minmax(0, 3fr) minmax(0, 2fr);--markc-col-gap:2rem");
  assert.equal(grid.children.length, 2);
  assert.equal(grid.children[0].querySelectorAll("hr").length, 2);
  assert.equal(grid.querySelector(".right .markc-step")?.textContent, "Answer");
  assert.equal(slides[1].querySelector(".markc-slide-notes")?.textContent, "Speaker cue");
  assert.doesNotMatch(body.textContent!, /Speaker cue/);
  const groups = slides[2].querySelectorAll(".markc-columns");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].previousElementSibling?.textContent, "Intro");
  assert.equal(groups[0].nextElementSibling?.textContent, "Full width.");
  assert.ok(groups[1].querySelector(".markc-cite"));
  assert.ok(slides[3].querySelector(".markc-references"));
  assert.doesNotMatch(result.rawMarkdown.deck, /^::(?:col|columns|endcolumns|slide|pause|notes)\b/m);
  assert.match(result.rawMarkdown.deck, /Speaker cue/);
});

test("shorthand supports three columns, early closing and a layout override inside the last column", async t => {
  const open = await buildDeck(t, [
    "# Cover {#start}", "", "---", "", "## Example", "Left", '::col{ratio="1:2:3"}',
    "Middle", "::col", ":::algorithm{#jump}", "Go -> start", ":::",
    '::slide{layout="center" class="special"}', "::endcolumns", "Full width.",
  ].join("\n"));
  const { win, doc } = await open();
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight" }));
  const slide = doc.querySelector(".markc-slide.is-active")!;
  assert.ok(slide.matches(".special.is-center"));
  const grid = slide.querySelector(".markc-columns")!;
  assert.equal(grid.children.length, 3);
  assert.equal(grid.getAttribute("style"), "grid-template-columns:minmax(0, 1fr) minmax(0, 2fr) minmax(0, 3fr)");
  assert.equal(grid.nextElementSibling?.textContent, "Full width.");
  grid.querySelector<HTMLElement>(".markc-alg-line")!.click();
  assert.equal(doc.querySelector(".is-active")?.getAttribute("data-slide-num"), "1");
  assert.equal(win.location.hash, "#start");
});

test("column validation diagnoses malformed markers in their own container and page", async t => {
  const rootDir = await tmpProject(t);
  const cases: Array<["doc" | "slides", string, RegExp, number]> = [
    ["doc", "# Intro\n\n::columns\nLeft\n::col\nRight", /Unclosed ::columns block/, 3],
    ["doc", "Left\n::col\nRight", /::col must appear inside/, 2],
    ["doc", "::endcolumns", /Unexpected ::endcolumns/, 1],
    ["doc", "::columns\nA\n::columns\nB\n::endcolumns\n::endcolumns", /Nested ::columns/, 3],
    ["doc", "::columns\n:::fold\n::columns\nA\n::endcolumns\n:::\n::endcolumns", /Nested ::columns/, 3],
    ["doc", "::columns\n::endcolumns", /Empty ::columns/, 1],
    ["slides", "::endcolumns\nA\n::col\nB", /Unexpected ::endcolumns/, 1],
    ["slides", ":::fold\nLeft\n::col\nRight\n:::", /::col must appear inside/, 3],
    ["slides", "::columns\nA\n::col\nB\n\n---\n\n::endcolumns", /Unexpected ::endcolumns/, 8],
    ["slides", "::columns\n::col\n\n---", /Empty ::columns/, 1],
    ["doc", ":::columns\n:::col\ntext\n:::", /Unknown directive/, 1],
  ];
  for (const [layout, source, message, line] of cases) {
    await fs.writeFile(path.join(rootDir, "sample.md"), source);
    const result = await compileProject({ rootDir, docs: "sample.md", site: { layout }, plugins: defaultPlugins() });
    assert.match(result.errors[0]?.message ?? "", message, source);
    assert.equal(result.errors[0]?.line, line, source);
    assert.equal(result.pages.length, 0);
  }
});

/** Open fresh documents with the emitted scripts in their real load order, including reloads. */
async function buildDeck(t: TestContext, body: string, files: Record<string, string> = {}) {
  const rootDir = await tmpProject(t);
  await fs.writeFile(path.join(rootDir, "deck.md"), "---\nlayout: slides\n---\n" + body);
  for (const [name, contents] of Object.entries(files)) {
    await fs.writeFile(path.join(rootDir, name), contents);
  }
  const config = { rootDir, docs: "deck.md", repos: { demo: "." }, plugins: defaultPlugins() };
  const result = await compileProject(config);
  assert.deepEqual(result.errors, []);
  const out = path.join(rootDir, "dist");
  await renderStaticSite(out, result, config);
  const [html, bus, slides, css] = await Promise.all(
    ["deck.html", "bus.js", "slides.js", "slides.css"].map(name => fs.readFile(path.join(out, "web", name), "utf8")),
  );

  return async (suffix = "", setup?: (win: JSDOM["window"]) => void) => {
    const dom = new JSDOM(html, {
      url: "https://example.test/deck.html" + suffix,
      runScripts: "outside-only",
    });
    t.after(() => dom.window.close());
    const win = dom.window;
    const doc = win.document;
    win.Element.prototype.scrollIntoView = () => {};
    const style = doc.createElement("style");
    style.textContent = css;
    doc.head.appendChild(style);
    setup?.(win);
    win.eval(bus);
    win.eval(slides);
    await new Promise<void>(resolve => win.addEventListener("load", () => resolve(), { once: true }));
    return { win, doc };
  };
}

test("shortcut help accepts both question marks and Shift+Slash without toggling on repeat", async t => {
  const open = await buildDeck(t, "# Cover");
  const { win, doc } = await open();
  const modal = doc.getElementById("markc-help-modal")!;
  const press = (init: KeyboardEventInit, target: HTMLElement = doc.body) => {
    target.dispatchEvent(new win.KeyboardEvent("keydown", { ...init, bubbles: true }));
  };

  for (const key of [
    { key: "?" },
    { key: "？" },
    { key: "/", code: "Slash", shiftKey: true },
    { key: "Process", code: "Slash", shiftKey: true },
  ]) {
    press(key);
    assert.equal(modal.hidden, false, key.key);
    press({ ...key, repeat: true });
    assert.equal(modal.hidden, false, "holding the shortcut keeps help open");
    press(key);
    assert.equal(modal.hidden, true);
  }

  press({ key: "?", ctrlKey: true });
  press({ key: "？" }, doc.body.appendChild(doc.createElement("input")));
  assert.equal(modal.hidden, true);
});

test("printing gives each slide its own page box and restores the live deck", async t => {
  const open = await buildDeck(t, [
    "# Cover", "", "---", "", "## Results {#results}", "",
    "::pause", "Answer", "", ":::notes", "Private notes", ":::",
    "", '::widget[demo.js]{fallback="demo.svg" alt="Static figure"}',
  ].join("\n"), { "demo.js": "", "demo.svg": "<svg/>" });
  const { win, doc } = await open("?view=read&theme=dark#results");
  const print = () => win.dispatchEvent(new win.Event("beforeprint"));
  const restore = () => win.dispatchEvent(new win.Event("afterprint"));

  // JSDOM has no print preview. Apply the emitted print rules to the same DOM.
  const sheet = doc.querySelector("style")!.sheet!;
  const media = Array.from(sheet.cssRules).find(rule => rule.cssText.startsWith("@media print")) as CSSMediaRule;
  const style = doc.createElement("style");
  style.textContent = Array.from(media.cssRules, rule => rule.cssText).join("\n");
  const computed = (selector: string) => win.getComputedStyle(doc.querySelector(selector)!);
  assert.equal(computed(".markc-widget-print").display, "none");
  print();
  doc.head.appendChild(style);
  assert.equal(computed(".markc-widget-print").display, "block");
  assert.equal(computed(".markc-widget-mount").display, "none");
  assert.equal(doc.documentElement.dataset.theme, "light");
  assert.equal(computed(".markc-slides-viewport").display, "contents");
  assert.equal(computed(".markc-deck").display, "contents");
  assert.equal(computed(".markc-slide").breakInside, "avoid");
  assert.equal(computed(".markc-slide + .markc-slide").breakBefore, "page");
  assert.equal(computed(".markc-step").visibility, "visible");
  assert.equal(computed(".markc-slide-notes").display, "none");
  assert.equal(computed(".markc-slides-hud").display, "none");
  style.remove();
  restore();
  assert.equal(doc.body.dataset.slideView, "read");
  assert.equal(doc.documentElement.dataset.theme, "dark");
  assert.equal(win.location.hash, "#results");
  assert.equal(doc.querySelector(".is-active")?.getAttribute("data-slide-num"), "2");

  win.requestAnimationFrame = cb => { cb(0); return 1; };
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "o" }));
  assert.equal(doc.body.classList.contains("is-overview"), true);
  print();
  assert.equal(doc.body.classList.contains("is-overview"), false);
  restore();
  assert.equal(doc.body.classList.contains("is-overview"), true);
  assert.equal(doc.documentElement.dataset.theme, "dark");
});

test("diagram navigation keeps the moving slide inside a non-scrollable presentation stage", async t => {
  const open = await buildDeck(t, [
    "## Diagram", "::diagram[menu.svg]", "", "---", "", "## Chart {#slide-chart}", "Plot",
    "", "---", "", "## Next",
  ].join("\n"), {
    "menu.svg": '<svg xmlns="http://www.w3.org/2000/svg"><g data-markc-ref="slide-chart"><text>Chart</text></g></svg>',
  });
  const { win, doc } = await open();
  doc.querySelector(".markc-diagram-wrap text")!.dispatchEvent(
    new win.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  const active = () => doc.querySelector(".markc-slide.is-active")!.getAttribute("data-slide-num");
  assert.equal(win.location.hash, "#slide-chart");
  assert.equal(active(), "2");
  // JSDOM doesn't scroll. Guard the CSS that prevents scrollIntoView from
  // scrolling the entire stage while the destination is still translated.
  for (const id of ["markc-slides-viewport", "markc-deck"]) {
    assert.equal(win.getComputedStyle(doc.getElementById(id)!).overflow, "clip");
  }
  assert.equal(win.getComputedStyle(doc.querySelector(".is-active .markc-slide-body")!).overflowY, "auto");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight" }));
  assert.equal(active(), "3");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft" }));
  assert.equal(active(), "2");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "v" }));
  assert.equal(win.getComputedStyle(doc.getElementById("markc-deck")!).overflow, "visible");
});

test("handout history restores the slide rather than a presentation scroll offset", async t => {
  const open = await buildDeck(t, [
    "# Cover", "", "---", "", "## Diagram", ":ref[plot]", "", "---", "", "## Plot {#plot}",
  ].join("\n"));
  const { win, doc } = await open("", window => {
    // JSDOM lacks browser scroll restoration and CSS.escape for numeric hashes.
    window.history.scrollRestoration = "auto";
    window.CSS = { escape: (value: string) => value } as typeof CSS;
  });
  const key = (key: string) => doc.dispatchEvent(new win.KeyboardEvent("keydown", { key }));
  key("ArrowRight");
  doc.querySelector<HTMLAnchorElement>(".markc-ref")!.click();
  key("v");
  assert.equal(win.history.scrollRestoration, "manual");
  assert.equal(win.location.hash, "#plot");

  const scrolls: string[] = [];
  win.Element.prototype.scrollIntoView = function () {
    scrolls.push(this.closest(".markc-slide")!.getAttribute("data-slide-num")!);
  };
  const traverse = async (direction: "back" | "forward") => {
    const changed = new Promise<void>(resolve => win.addEventListener("hashchange", () => resolve(), { once: true }));
    win.history[direction]();
    await changed;
  };
  await traverse("back");
  assert.equal(win.location.hash, "#2");
  assert.equal(scrolls.at(-1), "2");
  assert.equal(doc.querySelector(".is-active")!.getAttribute("data-slide-num"), "2");
  await traverse("forward");
  assert.equal(win.location.hash, "#plot");
  assert.equal(scrolls.at(-1), "3");
});

test("chart hover previews without navigating, while a click reveals the target slide and step", async t => {
  const open = await buildDeck(t, [
    "## Chart", ':::chart{src="bench.csv" x="x" y="y"}', ":::",
    "", "---", "", "## Results", "", "::pause", "", "### Detail {#detail}",
  ].join("\n"), { "bench.csv": "x,y,target\n1,2,detail\n2,3,detail\n" });
  const { win, doc } = await open();
  const mark = doc.querySelector('[data-markc-metric][data-markc-ref="deck#detail"]')!;
  const detail = doc.getElementById("detail")!;
  const step = detail.closest(".markc-step")!;
  const page = detail.closest(".markc-slide")!;
  mark.dispatchEvent(new win.MouseEvent("mouseenter"));
  await new Promise(resolve => win.setTimeout(resolve, 150));
  assert.equal(doc.querySelector<HTMLElement>(".markc-hover-card")!.hidden, false);
  assert.ok(detail.classList.contains("markc-highlighted"));
  assert.equal(win.location.hash, "#1");
  assert.equal(page.classList.contains("is-active"), false);
  assert.equal(step.classList.contains("is-revealed"), false);

  mark.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.ok(page.classList.contains("is-active"));
  assert.ok(step.classList.contains("is-revealed"));
  assert.equal(win.location.hash, "#detail");
});

test("nested pauses use the same order for arrow keys and reference jumps", async t => {
  const open = await buildDeck(t, [
    "## Compare", ":ref[answer]", "", "::pause", "",
    "::columns", "Left", "", "::pause", "", "### Answer {#answer}",
    "::col", "Right", "::endcolumns", "", "::pause", "", "Conclusion",
  ].join("\n"));
  const { win, doc } = await open();
  const revealed = () => Array.from(doc.querySelectorAll(".markc-step"), el => el.classList.contains("is-revealed"));
  const key = (key: string) => doc.dispatchEvent(new win.KeyboardEvent("keydown", { key }));
  assert.deepEqual(revealed(), [false, false, false]);
  key("ArrowRight");
  assert.deepEqual(revealed(), [true, false, false]);
  key("ArrowLeft");
  doc.querySelector<HTMLAnchorElement>(".markc-ref")!.click();
  assert.deepEqual(revealed(), [true, true, false]);
  key("ArrowRight");
  assert.equal(win.location.hash, "#1.3");
  assert.deepEqual(revealed(), [true, true, true]);

  const handout = await open("?view=read#answer");
  assert.equal(handout.doc.body.dataset.slideView, "read");
  assert.equal(handout.doc.querySelectorAll(".markc-step.is-revealed").length, 2);
  assert.equal(handout.win.location.hash, "#answer");
});

test("reloading a code region or range restores the slide, pause, focus expansion and exact lines", async t => {
  const open = await buildDeck(t, [
    "# Cover", "", "---", "", "## Code", "",
    ':ref[region]{to="src:core"} :ref[range]{to="src:L2-L3"}',
    "", "::pause", "", '::code[@demo/sample.py]{id="src" focus="setup"}',
  ].join("\n"), {
    "sample.py": [
      "# @region: setup", "x = 0", "# @endregion: setup",
      "# @region: core", "x += 1", "print(x)", "# @endregion: core",
    ].join("\n"),
  });
  const { win, doc } = await open();
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight" }));
  for (const id of ["src:core", "src:L2-L3"]) {
    doc.querySelector<HTMLAnchorElement>(`[data-markc-ref="deck#${id}"]`)!.click();
    assert.equal(win.location.hash, "#" + id);
    const fresh = await open(win.location.hash);
    assert.equal(fresh.win.location.hash, "#" + id);
    assert.equal(fresh.doc.querySelector(".is-active")?.getAttribute("data-slide-num"), "2");
    assert.ok(fresh.doc.querySelector(".markc-step.is-revealed .markc-code.is-expanded"));
    assert.deepEqual(Array.from(fresh.doc.querySelectorAll(".line.markc-flash"), el => el.id), ["src:L2", "src:L3"]);
  }
});

test("scrolling a handout updates the counter, hash and return position for keyboard and toolbar", async t => {
  const open = await buildDeck(t, "# Cover\n\n---\n\n## Second\n\n---\n\n## Third");
  const { win, doc } = await open("?view=read");
  const slides = Array.from(doc.querySelectorAll<HTMLElement>(".markc-slide"));
  let centered = 1;
  for (const [i, slide] of slides.entries()) {
    slide.getBoundingClientRect = () => new win.DOMRect(0, (i - centered) * win.innerHeight, 640, win.innerHeight);
  }
  win.dispatchEvent(new win.Event("scroll"));
  win.dispatchEvent(new win.Event("scrollend"));
  assert.equal(doc.getElementById("markc-slide-counter")!.textContent, "2 / 3");
  assert.equal(win.location.hash, "#2");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "v" }));
  assert.equal(doc.querySelector(".is-active"), slides[1]);

  const toggle = doc.getElementById("markc-slides-view-btn")!;
  toggle.click();
  centered = 2;
  win.dispatchEvent(new win.Event("scroll"));
  win.dispatchEvent(new win.Event("scrollend"));
  toggle.click();
  assert.equal(doc.querySelector(".is-active"), slides[2]);
  assert.equal(win.location.hash, "#3");
});

test("nested speaker notes belong to the correct slide and retain their content and order", async t => {
  const open = await buildDeck(t, [
    "## One", "", "::columns", "Left", "", ":::notes", "First **cue**", ":::",
    "::col", "Right", "", ":::notes", "Second cue", ":::", "::endcolumns",
    "", ":::notes", "Third cue", ":::", "", "---", "", "## Two", "", "Audience",
  ].join("\n"));
  const { win, doc } = await open();
  const pages = doc.querySelectorAll(".markc-slide");
  const notes = pages[0].querySelector<HTMLElement>(".markc-slide-notes")!;
  assert.equal(doc.body.dataset.hasNotes, "true");
  assert.doesNotMatch(pages[0].querySelector(".markc-slide-body")!.textContent!, /cue/);
  assert.equal(pages[0].querySelectorAll(".markc-col").length, 2);
  assert.equal(notes.querySelector("strong")?.textContent, "cue");
  assert.match(notes.textContent!, /First cue.*Second cue.*Third cue/s);
  assert.equal(pages[1].querySelector(".markc-slide-notes"), null);
  assert.equal(win.getComputedStyle(notes).display, "none");
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "n" }));
  assert.equal(win.getComputedStyle(notes).display, "block");
});

test("an unrevealed step previews on hover and highlights in place once revealed", async t => {
  const open = await buildDeck(t, [
    "## Example", "", ':ref[See line]{to="alg:L1"}', "", "::pause", "",
    ":::algorithm{#alg}", "Load Q", ":::",
  ].join("\n"));
  const { win, doc } = await open();
  const link = doc.querySelector<HTMLAnchorElement>(".markc-ref")!;
  const line = doc.getElementById("alg:L1")!;
  line.getBoundingClientRect = () => new win.DOMRect(20, 100, 300, 30);
  const card = doc.querySelector<HTMLElement>(".markc-hover-card")!;
  link.dispatchEvent(new win.MouseEvent("mouseenter"));
  await new Promise(resolve => win.setTimeout(resolve, 260));
  assert.equal(card.hidden, false);
  assert.match(card.textContent!, /Load Q/);
  assert.equal(line.classList.contains("markc-highlighted"), false);
  link.dispatchEvent(new win.MouseEvent("mouseleave"));
  link.click();
  link.dispatchEvent(new win.MouseEvent("mouseenter"));
  assert.equal(card.hidden, true);
  assert.equal(line.classList.contains("markc-highlighted"), true);
});

test("slide overflow diagnostics run only in preview, and recheck resized content", async t => {
  const open = await buildDeck(t, "# Cover\n\n---\n\n## Chart\n\nContent");
  const warnings: string[] = [];
  let height = 644;
  let width = 802;
  let resize: (() => void) | undefined;
  function setup(win: JSDOM["window"]) {
    const body = win.document.querySelectorAll(".markc-slide-body")[1];
    Object.defineProperties(body, {
      clientHeight: { value: 565 }, scrollHeight: { get: () => height },
      clientWidth: { value: 800 }, scrollWidth: { get: () => width },
    });
    win.console.warn = (message: string) => warnings.push(message);
    win.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) { resize = () => callback([], this); }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  await open("", setup);
  assert.equal(resize, undefined);
  assert.deepEqual(warnings, []);
  const { doc, win } = await open("", window => {
    setup(window);
    const marker = window.document.createElement("script");
    marker.setAttribute("data-markc-serve", "");
    window.document.body.append(marker);
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Slide 2.*79px vertically: Chart/);
  resize!();
  assert.equal(warnings.length, 1);
  height = 565;
  resize!();
  height = 644;
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "v" }));
  resize!();
  assert.equal(warnings.length, 1);
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "v" }));
  resize!();
  assert.equal(warnings.length, 2);
  height = 565;
  width = 850;
  resize!();
  assert.match(warnings[2], /Slide 2.*50px horizontally: Chart/);
});

test("slide diagrams and charts reserve caption space without shrinking legend swatches", async t => {
  const open = await buildDeck(t, [
    "## Comparison", "One paragraph before the chart.", "",
    ':::chart{mark="bar" src="perf.csv" x="seq" y="ms" series="backend" title="Timing"}', ":::",
    "", "---", "", "## Trend", "",
    ':::chart{mark="line" src="perf.csv" x="seq" y="ms" title="Trend"}', ":::",
    "", "---", "", "## Diagram", "", "::diagram[chart.svg]",
  ].join("\n"), {
    "perf.csv": "seq,ms,backend\n2,14,Eager\n2,3,Triton\n4,55,Eager\n4,8,Triton\n",
    "chart.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"/>',
  });
  const { win, doc } = await open();
  // JSDOM has no layout engine. Check that the shipped CSS matches both real Plot trees.
  const diagram = doc.querySelector(".markc-diagram-wrap > svg")!;
  assert.equal(win.getComputedStyle(diagram).maxHeight, "100%");
  for (const selector of [".markc-plot-wrap > figure > svg", ".markc-plot-wrap > svg"]) {
    const plot = doc.querySelector(selector)!;
    const widget = plot.closest(".markc-widget")!;
    assert.equal(win.getComputedStyle(widget.closest(".markc-slide-body")!).display, "flex");
    assert.equal(win.getComputedStyle(widget).flexDirection, "column");
    assert.equal(win.getComputedStyle(plot.closest(".markc-plot-wrap")!).minHeight, "0");
    assert.equal(win.getComputedStyle(plot).maxHeight, "100%");
    assert.ok(widget.querySelector("figcaption"));
  }
  const swatch = doc.querySelector('.markc-plot-wrap [class*="swatch"] svg')!;
  assert.notEqual(win.getComputedStyle(swatch).maxHeight, "100%");
});
