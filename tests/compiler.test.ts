import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { compileProject, flattenDocInputs, writeLayer1Outputs } from "../core/compiler.js";
import { defaultPlugins } from "../plugins/index.js";
import { renderStaticSite } from "../web/render-site.js";

test("compiles multi-doc project with code slices, bib, algorithms, charts, assets, and both backends", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-full-"));
  await fs.mkdir(path.join(tmpDir, "docs"), { recursive: true });
  await fs.mkdir(path.join(tmpDir, "data"), { recursive: true });
  await fs.mkdir(path.join(tmpDir, "assets"), { recursive: true });
  await fs.mkdir(path.join(tmpDir, "repo", "pkg"), { recursive: true });

  await fs.writeFile(path.join(tmpDir, "assets", "steps.png"), "fallback");
  await fs.writeFile(path.join(tmpDir, "assets", "sample.txt"), "asset-ok", "utf8");

  await fs.writeFile(
    path.join(tmpDir, "repo", "pkg", "sample.py"),
    [
      "# @region: count_params",
      "def count_parameters(n):",
      "    return n * 2",
      "# @endregion: count_params",
      "",
      "# @region: fa2_forward",
      "def flash_attention_forward(q, k, v):",
      "    return q",
      "# @endregion: fa2_forward",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(tmpDir, "references.bib"),
    [
      "@inproceedings{dao2022flashattention,",
      "  title = {FlashAttention: Fast and Memory-Efficient Exact Attention},",
      "  author = {Tri Dao and Christopher R{\\'e}},",
      "  booktitle = {NeurIPS},",
      "  year = {2022},",
      "  url = {https://arxiv.org/abs/2205.14135}",
      "}",
      "@inproceedings{milakov2018online,",
      "  title = {Online normalizer calculation for softmax},",
      "  author = {Maxim Milakov and Natalia Gimelshein},",
      "  year = {2018},",
      "  url = {https://arxiv.org/abs/1805.02867}",
      "}",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(tmpDir, "data", "roofline.csv"),
    [
      "ai,tflops,label,target,note",
      "12,18,Eager Attn,flash-attn#online-softmax,Memory-bound",
      "847,209,GEMM step29,gemm#step29,Compute-bound",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(tmpDir, "data", "steps.csv"),
    [
      "step,tflops,ms,label,annotate,target,note",
      "0,0.291,407.47,step0,,step22,Naive",
      "22,175.3,0.675,step22,22 B配对,step22,Register paired",
      "29,209.0,0.566,step29,29 展开,step29,Final",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(tmpDir, "docs", "model.md"),
    [
      "---",
      "id: model",
      "title: Model",
      "---",
      "# Model",
      "## KV Cache {#kv-cache}",
      "KV Cache stores past keys and values.",
      "::code[@infra/pkg/sample.py#count_params]{id=\"code-qwen3-params\" title=\"count_parameters\"}",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(tmpDir, "docs", "gemm.md"),
    [
      "---",
      "id: gemm",
      "title: GEMM",
      "---",
      "# GEMM",
      ":::chart{id=\"gemm-steps\" mark=\"line\" src=\"data/steps.csv\" x=\"step\" y=\"tflops\" baseline=\"243.2\" baselineLabel=\"cuBLAS\" fallback=\"assets/steps.png\" title=\"GEMM Performance\"}",
      ":::",
      "See :ref[model#kv-cache], :cite[dao2022flashattention], and [Repo](https://github.com/example/repo).",
      "## Step 22 {#step22}",
      "Paired B register layout.",
      "## Step 29 {#step29}",
      "Four-slot unroll.",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(tmpDir, "docs", "flash-attn.md"),
    [
      "---",
      "id: flash-attn",
      "title: FlashAttention",
      "---",
      "# FlashAttention",
      "## Online Softmax 与 $L_i$ 更新 {#online-softmax}",
      "Online softmax :cite[milakov2018online, dao2022flashattention].",
      ":::algorithm{id=\"fa2-fwd\" title=\"Algorithm 1: FlashAttention-2 Forward Pass\"}",
      "```text",
      "1. Load Q block",
      "2. Rescale O using $L_i$ -> gemm#step29",
      "```",
      ":::",
      "See :ref[第 2 行]{to=\"fa2-fwd:L2\"} and code below.",
      "::code[@infra/pkg/sample.py#fa2_forward]{id=\"code-fa2\" title=\"fa2_forward\"}",
      ":::chart{id=\"a800-roofline\" mark=\"roofline\" src=\"data/roofline.csv\" peakFlops=\"312\" memBw=\"2.0\" title=\"Roofline\"}",
      ":::",
    ].join("\n"),
    "utf8",
  );

  const cfg = {
    rootDir: tmpDir,
    docs: ["docs/model.md", "docs/gemm.md", "docs/flash-attn.md"],
    bib: "references.bib",
    assets: "assets",
    repos: { infra: "repo" },
    baseUrl: "https://example.com/blog",
    plugins: defaultPlugins(),
  };

  const result = await compileProject(cfg);
  assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
  assert.equal(result.pages.length, 3);

  // Global xref manifest
  assert.ok(result.xref.symbols["model#kv-cache"]);
  assert.ok(result.xref.symbols["model#code-qwen3-params"]);
  assert.ok(result.xref.symbols["gemm#step22"]);
  assert.ok(result.xref.symbols["flash-attn#fa2-fwd"]);
  assert.ok(result.xref.symbols["flash-attn#fa2-fwd:L2"]);
  assert.ok(result.xref.symbols["bib#dao2022flashattention"]);
  assert.ok(result.xref.symbols["bib#milakov2018online"]);

  // Clean Bib HoverCard
  const bibCard = result.xref.symbols["bib#dao2022flashattention"].previewHtml;
  assert.doesNotMatch(bibCard, /Paper Reference/i);
  assert.doesNotMatch(bibCard, /markc-card-body/);
  assert.match(bibCard, /Christopher Ré/);

  // FlashAttention page: algorithm + code + Roofline SVG + structured TOC
  const faPage = result.pages.find((p) => p.docId === "flash-attn")!;
  assert.ok(faPage.symbols["flash-attn#fa2-fwd:L2"]);
  assert.ok(faPage.symbols["gemm#step29"]);
  assert.match(faPage.html, /class="markc-algorithm"/);
  assert.match(faPage.html, /class="markc-code"/);
  assert.match(faPage.html, /data-widget-type="roofline"/);
  assert.match(faPage.html, /class="markc-plot-mark is-clickable"/);
  assert.match(faPage.html, /data-markc-ref="gemm#step29"/);

  // Auto-generated static SVG asset emitted for Raw Markdown when fallback is omitted
  assert.ok(result.rawAssets["assets/charts/flash-attn/a800-roofline.svg"]);
  assert.match(result.rawAssets["assets/charts/flash-attn/a800-roofline.svg"], /^<svg[\s\S]*<\/svg>$/);

  // Structured TOC plugin avoids KaTeX duplicate text bug
  const toc = faPage.widgets["toc"] as { items: Array<{ text: string }> };
  assert.ok(toc.items.some((i) => i.text.includes("L_i") && !i.text.includes("LiL_i")));

  // External HTTP(S) links open in new tab with noopener noreferrer; internal refs do not
  const gemmPage = result.pages.find((p) => p.docId === "gemm")!;
  assert.match(
    gemmPage.html,
    /<a href="https:\/\/github\.com\/example\/repo" target="_blank" rel="noopener noreferrer">Repo<\/a>/,
  );
  assert.doesNotMatch(gemmPage.html, /href="model\.html#kv-cache"[^>]*target="_blank"/);

  // Raw Markdown degrades cleanly
  const faRaw = result.rawMarkdown["flash-attn"];
  assert.doesNotMatch(faRaw, /:::algorithm/);
  assert.match(faRaw, /Algorithm 1: FlashAttention-2 Forward Pass/);
  assert.match(faRaw, /def flash_attention_forward/);

  const gemmRaw = result.rawMarkdown["gemm"];
  assert.doesNotMatch(gemmRaw, /:ref\[|:cite\[|:::chart|\{#step22\}/);
  assert.match(gemmRaw, /https:\/\/example\.com\/blog\/model\.html#kv-cache/);
  assert.match(gemmRaw, /!\[GEMM Performance\]\(assets\/steps\.png\)/);
  assert.match(gemmRaw, /## References/);

  // Static assets copied into both dist/web/assets and dist/raw/assets
  const outDir = path.join(tmpDir, "dist");
  await writeLayer1Outputs(outDir, result, cfg);
  await renderStaticSite(outDir, result, cfg);
  assert.equal(await fs.readFile(path.join(outDir, "web/assets/sample.txt"), "utf8"), "asset-ok");
  assert.equal(await fs.readFile(path.join(outDir, "raw/assets/sample.txt"), "utf8"), "asset-ok");
  assert.ok(await fs.stat(path.join(outDir, "web/shell.js")));
  assert.ok(await fs.stat(path.join(outDir, "web/bus.js")));

  // Multi-doc pager: first has next only, middle has prev & next, last has prev only
  const modelHtml = await fs.readFile(path.join(outDir, "web/model.html"), "utf8");
  const gemmHtml = await fs.readFile(path.join(outDir, "web/gemm.html"), "utf8");
  const faHtml = await fs.readFile(path.join(outDir, "web/flash-attn.html"), "utf8");
  const indexList = await fs.readFile(path.join(outDir, "web/index.html"), "utf8");
  assert.match(indexList, /<p class="markc-credit">本站使用 /);
  assert.match(modelHtml, /<p class="markc-credit">本文档使用 /);
  for (const html of [indexList, modelHtml, gemmHtml, faHtml]) {
    assert.match(html, /<p class="markc-credit">(?:本站|本文档)使用 <a href="https:\/\/github\.com\/Qi-Zhan\/markc"[^>]*>markc<\/a> 构建<\/p>/);
    const headNav = html.match(/<nav class="markc-nav">[\s\S]*?<\/nav>/)![0];
    assert.doesNotMatch(headNav, /href="(?:gemm|model|flash-attn)\.html"|markc-github-link/);
  }
  assert.match(indexList, /href="gemm\.html"/);
  assert.match(modelHtml, /<footer[^>]*>\s*<nav class="markc-pager"[\s\S]*?<\/nav>\s*<p class="markc-credit">/);
  assert.doesNotMatch(modelHtml, /rel="prev"/);
  assert.match(modelHtml, /href="gemm\.html" rel="next"/);
  assert.match(gemmHtml, /href="model\.html" rel="prev"/);
  assert.match(gemmHtml, /href="flash-attn\.html" rel="next"/);
  assert.match(faHtml, /href="gemm\.html" rel="prev"/);
  assert.doesNotMatch(faHtml, /rel="next"/);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("catches unknown directives, dangling refs/cites, missing code regions, and bad algorithm links", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-test-"));
  await fs.mkdir(path.join(tmpDir, "repo"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, "repo", "a.py"), "x = 1\n", "utf8");

  await fs.writeFile(
    path.join(tmpDir, "bad.md"),
    [
      "---",
      "id: bad",
      "---",
      "# Broken Doc",
      "Typo directive: :rfe[something]",
      "Bad ref: :ref[nonexistent]",
      "Bad cite: :cite[no_such_paper]",
      "Empty cite: :cite[]",
      "::code[@infra/a.py#missing_region]",
      ":::algorithm{id=\"bad-alg\" title=\"Bad\"}",
      "```text",
      "Step 1 -> missing-section",
      "```",
      ":::",
    ].join("\n"),
    "utf8",
  );

  const result = await compileProject({
    rootDir: tmpDir,
    docs: ["bad.md"],
    repos: { infra: "repo" },
    plugins: defaultPlugins(),
  });

  assert.ok(result.errors.some((e) => e.plugin === "compiler" && e.message.includes(":rfe")));
  assert.ok(result.errors.some((e) => e.plugin === "ref"));
  assert.ok(result.errors.some((e) => e.plugin === "bib" && e.message.includes("no_such_paper")));
  assert.ok(result.errors.some((e) => e.plugin === "bib" && e.message.includes("Empty")));
  assert.ok(result.errors.some((e) => e.plugin === "code-ref"));
  assert.ok(result.errors.some((e) => e.plugin === "algorithm" && e.message.includes("missing-section")));

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("handles nested callouts in Raw Markdown and rejects reserved docIds", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-nested-"));
  const innerFence = ":::";
  const outerFence = innerFence + ":";
  await fs.writeFile(
    path.join(tmpDir, "nested.md"),
    [
      "---",
      "id: nested",
      "---",
      "# Nested",
      `${outerFence}insight[Outer]`,
      "Outer text",
      `${innerFence}note[Inner]`,
      "Inner text",
      innerFence,
      outerFence,
    ].join("\n"),
    "utf8",
  );

  const okRes = await compileProject({
    rootDir: tmpDir,
    docs: ["nested.md"],
    plugins: defaultPlugins(),
  });
  assert.equal(okRes.errors.length, 0, JSON.stringify(okRes.errors));
  assert.match(okRes.rawMarkdown["nested"], /> \*\*Insight · Outer\*\*/);
  assert.match(okRes.rawMarkdown["nested"], /> > \*\*Note · Inner\*\*/);

  await fs.writeFile(
    path.join(tmpDir, "index.md"),
    "---\nid: index\n---\n# Index\n",
    "utf8",
  );
  const badIdRes = await compileProject({
    rootDir: tmpDir,
    docs: ["index.md"],
    plugins: defaultPlugins(),
  });
  assert.ok(badIdRes.errors.some((e) => e.message.includes("Reserved docId")));

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("discovers directories and globs, deduplicates, preserves config/natural order, and auto-links across files", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-dir-"));
  await fs.mkdir(path.join(tmpDir, "docs", "nested"), { recursive: true });
  await fs.mkdir(path.join(tmpDir, "docs", ".hidden"), { recursive: true });

  await fs.writeFile(
    path.join(tmpDir, "docs", "02-second.md"),
    [
      "---",
      "id: second",
      "---",
      "# Second {#sec-two}",
      "See :ref[first#sec-one] and :ref[third#sec-three].",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "docs", "01-first.md"),
    [
      "---",
      "id: first",
      "---",
      "# First {#sec-one}",
      "Backlink to :ref[second#sec-two].",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "docs", "nested", "03-third.md"),
    [
      "---",
      "id: third",
      "---",
      "# Third {#sec-three}",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(path.join(tmpDir, "docs", ".hidden", "skip.md"), "# Skip\n", "utf8");
  await fs.writeFile(path.join(tmpDir, "docs", "notes.txt"), "not markdown\n", "utf8");

  const dirRes = await compileProject({
    rootDir: tmpDir,
    docs: "docs",
    plugins: defaultPlugins(),
  });
  assert.equal(dirRes.errors.length, 0, JSON.stringify(dirRes.errors));
  assert.deepEqual(
    dirRes.pages.map((p) => p.docId),
    ["first", "second", "third"],
  );
  const secondPage = dirRes.pages.find((p) => p.docId === "second")!;
  assert.ok(secondPage.symbols["first#sec-one"]);
  assert.ok(secondPage.symbols["third#sec-three"]);
  // Without baseUrl, cross-doc :ref downgrades to a standard relative .md link
  assert.match(dirRes.rawMarkdown["second"], /\[First\]\(first\.md#sec-one\)/);
  assert.match(dirRes.rawMarkdown["second"], /\[Third\]\(third\.md#sec-three\)/);

  const globRes = await compileProject({
    rootDir: tmpDir,
    docs: ["docs/02-second.md", "docs/**/*.md"],
    plugins: defaultPlugins(),
  });
  assert.equal(globRes.errors.length, 0, JSON.stringify(globRes.errors));
  assert.deepEqual(
    globRes.pages.map((p) => p.docId),
    ["second", "first", "third"],
  );

  const missingRes = await compileProject({
    rootDir: tmpDir,
    docs: ["docs/does-not-exist.md"],
    plugins: defaultPlugins(),
  });
  assert.ok(missingRes.errors.some((e) => e.plugin === "compiler" && e.message.includes("not found")));

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("supports ::widget with compile-time validation, site config, index='first', and clean markdown.zip", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-widget-"));
  await fs.mkdir(path.join(tmpDir, "assets"), { recursive: true });

  await fs.writeFile(path.join(tmpDir, "assets", "demo-widget.js"), "console.log('ok');\n", "utf8");
  await fs.writeFile(path.join(tmpDir, "assets", "demo-fallback.svg"), "<svg></svg>", "utf8");
  await fs.writeFile(path.join(tmpDir, "assets", "favicon.svg"), "<svg></svg>", "utf8");

  await fs.writeFile(
    path.join(tmpDir, "intro.md"),
    [
      "---",
      "id: intro",
      "title: Intro",
      "---",
      "# Intro",
      ":::algorithm{id=\"alg-1\" title=\"Alg\"}",
      "```text",
      "Step 1",
      "```",
      ":::",
      "::widget[assets/demo-widget.js]{target=\"alg-1\" fallback=\"assets/demo-fallback.svg\"}",
    ].join("\n"),
    "utf8",
  );

  const cfg = {
    rootDir: tmpDir,
    site: {
      title: "My Book",
      brand: "My Brand",
      githubRepo: "https://github.com/example/notes.git",
      favicon: "assets/favicon.svg",
      index: "first" as const,
      lang: "en",
    },
    docs: ["intro.md"],
    assets: "assets",
    plugins: defaultPlugins(),
  };

  const result = await compileProject(cfg);
  assert.equal(result.errors.length, 0, JSON.stringify(result.errors));

  const page = result.pages[0]!;
  assert.match(page.html, /data-markc-widget="assets\/demo-widget\.js"/);
  assert.match(page.html, /data-target="intro#alg-1"/);
  assert.doesNotMatch(page.html, /<figcaption>/);
  assert.deepEqual(page.widgets["widgetScripts"], ["assets/demo-widget.js"]);
  assert.match(result.rawMarkdown["intro"], /!\[demo-fallback\]\(assets\/demo-fallback\.svg\)/);

  const outDir = path.join(tmpDir, "dist");
  await writeLayer1Outputs(outDir, result, cfg);
  await renderStaticSite(outDir, result, cfg);

  const indexHtml = await fs.readFile(path.join(outDir, "web/index.html"), "utf8");
  for (const html of [indexHtml, await fs.readFile(path.join(outDir, "web/intro.html"), "utf8")]) {
    assert.match(html, /<p class="markc-credit">This document was built with <a href="https:\/\/github\.com\/Qi-Zhan\/markc"[^>]*>markc<\/a><\/p>/);
    assert.match(html, /class="markc-icon-btn markc-github-link" href="https:\/\/github\.com\/example\/notes"/);
  }
  assert.match(indexHtml, /<html lang="en">/);
  assert.match(indexHtml, /<title>Intro · My Book<\/title>/);
  assert.match(indexHtml, /<link rel="icon" type="image\/svg\+xml" href="assets\/favicon\.svg" \/>/);
  assert.match(indexHtml, /class="markc-brand" href="index\.html">My Brand<\/a>/);
  assert.match(indexHtml, /<script type="module" src="assets\/demo-widget\.js"><\/script>/);
  assert.match(indexHtml, /href="markdown\.zip"/);
  // Single-doc sites omit the prev/next pager
  assert.doesNotMatch(indexHtml, /class="markc-pager"/);

  // Web gets widget JS & favicon; Raw excludes Web-only assets while keeping fallback SVG
  assert.ok(await fs.stat(path.join(outDir, "web/assets/demo-widget.js")));
  assert.ok(await fs.stat(path.join(outDir, "web/assets/favicon.svg")));
  assert.ok(await fs.stat(path.join(outDir, "raw/assets/demo-fallback.svg")));
  await assert.rejects(fs.stat(path.join(outDir, "raw/assets/demo-widget.js")));
  await assert.rejects(fs.stat(path.join(outDir, "raw/assets/favicon.svg")));

  // Valid PKZIP header for markdown.zip
  const zipBuf = await fs.readFile(path.join(outDir, "web/markdown.zip"));
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);

  // Compile-time validation catches missing script, missing fallback, dangling target, missing favicon
  await fs.writeFile(
    path.join(tmpDir, "broken.md"),
    [
      "---",
      "id: broken",
      "---",
      "::widget[assets/nope.js]",
      "::widget[assets/demo-widget.js]{target=\"missing-sym\" fallback=\"assets/nope.svg\"}",
    ].join("\n"),
    "utf8",
  );
  const badRes = await compileProject({
    rootDir: tmpDir,
    site: { favicon: "assets/missing-icon.svg" },
    docs: ["broken.md"],
    plugins: defaultPlugins(),
  });
  assert.ok(badRes.errors.some((e) => e.plugin === "widget" && e.message.includes("nope.js")));
  assert.ok(badRes.errors.some((e) => e.plugin === "widget" && e.message.includes("nope.svg")));
  assert.ok(badRes.errors.some((e) => e.plugin === "widget" && e.message.includes("missing-sym")));
  assert.ok(badRes.errors.some((e) => e.plugin === "compiler" && e.message.includes("missing-icon.svg")));

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("supports faceted bar-stack charts with top-of-bar annotations and optional figcaption", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-facet-bar-"));
  await fs.writeFile(
    path.join(tmpDir, "bench.csv"),
    [
      "seq,backend,phase,ms,annotate",
      "2K,Eager,Fwd,3.8,",
      "2K,Eager,Bwd,5.4,9.2 ms",
      "2K,Triton,Fwd,0.3,",
      "2K,Triton,Bwd,1.5,1.8 ms",
      "8K,Eager,Fwd,63.9,",
      "8K,Eager,Bwd,82.9,146.8 ms",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "doc.md"),
    [
      "---",
      "id: bench",
      "---",
      "# Bench",
      ':::chart{id="stacked" mark="bar-stack" src="bench.csv" facet="seq" x="backend" y="ms" series="phase" yLabel="ms"}',
      ":::",
    ].join("\n"),
    "utf8",
  );

  const res = await compileProject({
    rootDir: tmpDir,
    docs: ["doc.md"],
    plugins: defaultPlugins(),
  });
  assert.equal(res.errors.length, 0, JSON.stringify(res.errors));
  const html = res.pages[0].html;
  assert.match(html, /data-widget-type="bar-stack"/);
  assert.match(html, /146\.8 ms/);
  assert.match(html, /9\.2 ms/);
  assert.doesNotMatch(html, /<figcaption>/);
  assert.ok(res.rawAssets["assets/charts/bench/stacked.svg"]);

  await fs.rm(tmpDir, { recursive: true, force: true });
});


test("supports :::fold container (incl. nested headings), ::code dedent, line :ref, and validated nested @region focus", async () => {
  const { JSDOM } = await import("jsdom");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-fold-focus-"));
  await fs.mkdir(path.join(tmpDir, "repo"), { recursive: true });
  await fs.writeFile(
    path.join(tmpDir, "repo", "kernel.py"),
    [
      "if True:",
      "    # @region: outer",
      "    def kernel(a, b):",
      "        setup = a + b",
      "        # @region: core",
      "        out = setup * 2",
      "        return out",
      "        # @endregion: core",
      "    # @endregion: outer",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "doc.md"),
    [
      "---",
      "id: fold-demo",
      "---",
      "# Demo",
      ":::fold[查看推导]{id=\"proof-1\"}",
      "## Nested Method {#nested-method}",
      "Hidden derivation with $x^2$.",
      ":::",
      "::code[@src/kernel.py#outer]{id=\"code-k\" focus=\"core\" caption=\"Kernel\"}",
      "See :ref[proof-1], :ref[nested-method], :ref[code-k], and :ref[line 2]{to=\"code-k:L2\"}.",
    ].join("\n"),
    "utf8",
  );

  const res = await compileProject({
    rootDir: tmpDir,
    docs: ["doc.md"],
    repos: { src: "repo" },
    plugins: defaultPlugins(),
  });
  assert.equal(res.errors.length, 0, JSON.stringify(res.errors));

  const html = res.pages[0].html;
  // Parse with real DOM so duplicate class attributes cannot slip past regex checks
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  const foldEl = doc.querySelector('details.markc-fold#proof-1');
  assert.ok(foldEl, "details.markc-fold#proof-1 should exist");
  assert.ok(foldEl.querySelector("#nested-method"), "nested heading inside :::fold should have id");

  const codeFig = doc.querySelector("figure.markc-code.has-focus#code-k");
  assert.ok(codeFig, "focused code figure should exist");
  assert.ok(codeFig.querySelector("button.markc-code-toggle svg"), "icon toggle button should exist");

  const allLines = Array.from(codeFig.querySelectorAll("span.line"));
  const foldedLines = Array.from(codeFig.querySelectorAll("span.line.is-folded"));
  const visibleLines = allLines.filter((el) => !el.classList.contains("is-folded"));
  assert.equal(allLines.length, 4);
  assert.equal(foldedLines.length, 2, "lines 1-2 must genuinely carry class 'line is-folded'");
  assert.equal(visibleLines.length, 2, "only focused core lines 3-4 visible by default");
  assert.equal(doc.getElementById("code-k:L2")?.getAttribute("data-line"), "2");

  // Markers stripped and dedented to column 0
  const rawMd = res.rawMarkdown["fold-demo"];
  assert.doesNotMatch(rawMd, /@region:/);
  assert.match(rawMd, /\ndef kernel\(a, b\):/);
  assert.match(rawMd, /<details>\n<summary>查看推导<\/summary>/);

  // Compile-time validation catches missing focus sub-region AND unclosed nested @region
  await fs.writeFile(
    path.join(tmpDir, "repo", "unclosed.py"),
    [
      "# @region: outer",
      "x = 1",
      "# @region: core",
      "y = 2",
      "tail = 3",
      "# @endregion: outer",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "bad.md"),
    [
      "---",
      "id: bad-focus",
      "---",
      "::code[@src/kernel.py#outer]{focus=\"nonexistent\"}",
      "::code[@src/unclosed.py#outer]{focus=\"core\"}",
    ].join("\n"),
    "utf8",
  );
  const badRes = await compileProject({
    rootDir: tmpDir,
    docs: ["bad.md"],
    repos: { src: "repo" },
    plugins: defaultPlugins(),
  });
  assert.ok(
    badRes.errors.some(
      (e) => e.plugin === "code-ref" && e.message.includes("nonexistent"),
    ),
  );
  assert.ok(
    badRes.errors.some(
      (e) => e.plugin === "code-ref" && e.message.includes("Unclosed") && e.message.includes("core"),
    ),
  );

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("supports grouped docs (parts/volumes) while remaining backwards compatible with flat docs", async () => {
  const { JSDOM } = await import("jsdom");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "markc-groups-"));

  await fs.writeFile(
    path.join(tmpDir, "preface.md"),
    ["---", "id: preface", "title: 导言", "---", "# 导言"].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "ch1.md"),
    ["---", "id: ch1", "title: 01. 基础一", "order: 2", "---", "# 基础一", "## 核心概念 {#core}"].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "ch2.md"),
    ["---", "id: ch2", "title: 02. 基础二", "order: 1", "---", "# 基础二"].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(tmpDir, "ch3.md"),
    [
      "---",
      "id: ch3",
      "title: 03. 进阶一",
      "order: 1",
      "---",
      "# 进阶一",
      "回顾 :ref[基础概念]{to=\"ch1#core\"}。",
    ].join("\n"),
    "utf8",
  );

  const groupedDocs = [
    "preface.md",
    {
      title: "Part I · 基础篇",
      description: "Dense 全栈闭环",
      docs: ["ch1.md", "ch2.md"],
    },
    {
      title: "Part II · 进阶篇",
      docs: ["ch3.md"],
    },
  ];

  assert.deepEqual(flattenDocInputs(groupedDocs), ["preface.md", "ch1.md", "ch2.md", "ch3.md"]);

  const groupedConfig = {
    rootDir: tmpDir,
    site: { title: "AI Infra" },
    docs: groupedDocs,
    plugins: defaultPlugins(),
  };
  const res = await compileProject(groupedConfig);
  assert.equal(res.errors.length, 0, JSON.stringify(res.errors));

  // Config array order is the single source of truth (ignores frontmatter `order`).
  assert.deepEqual(
    res.pages.map((p) => p.docId),
    ["preface", "ch1", "ch2", "ch3"],
  );
  assert.equal(res.pages[0].group, undefined);
  assert.deepEqual(res.pages[1].group, { title: "Part I · 基础篇", description: "Dense 全栈闭环" });
  assert.deepEqual(res.pages[3].group, { title: "Part II · 进阶篇" });

  const outDir = path.join(tmpDir, "dist");
  await renderStaticSite(outDir, res, groupedConfig);
  const indexHtml = await fs.readFile(path.join(outDir, "web", "index.html"), "utf8");
  const indexDom = new JSDOM(indexHtml);
  const groups = Array.from(indexDom.window.document.querySelectorAll("section.markc-index-group"));
  assert.equal(groups.length, 2);
  assert.equal(groups[0].querySelector(".markc-index-group-title")?.textContent, "Part I · 基础篇");
  assert.equal(groups[0].querySelector(".markc-index-group-desc")?.textContent, "Dense 全栈闭环");
  assert.equal(groups[0].querySelectorAll("ul.markc-index-list li").length, 2);
  assert.equal(groups[1].querySelector(".markc-index-group-title")?.textContent, "Part II · 进阶篇");
  assert.equal(groups[1].querySelector(".markc-index-group-desc"), null);

  // Prev/next pager bridges across part boundaries cleanly
  const ch2Html = await fs.readFile(path.join(outDir, "web", "ch2.html"), "utf8");
  assert.match(ch2Html, /href="ch3\.html" rel="next"/);

  // Default flat docs still render a single ungrouped index list with no group metadata
  const flatConfig = {
    rootDir: tmpDir,
    site: { title: "Flat Docs" },
    docs: ["ch1.md", "ch2.md"],
    plugins: defaultPlugins(),
  };
  const flatRes = await compileProject(flatConfig);
  assert.equal(flatRes.errors.length, 0, JSON.stringify(flatRes.errors));
  assert.equal(flatRes.pages[0].group, undefined);
  const flatOut = path.join(tmpDir, "dist-flat");
  await renderStaticSite(flatOut, flatRes, flatConfig);
  const flatIndex = await fs.readFile(path.join(flatOut, "web", "index.html"), "utf8");
  assert.doesNotMatch(flatIndex, /markc-index-group/);
  assert.match(flatIndex, /<ul class="markc-index-list">/);

  // Invalid group config reports clear diagnostics
  const badRes = await compileProject({
    rootDir: tmpDir,
    docs: [{ title: "   ", docs: ["ch1.md"] }, { title: "Empty", docs: [] }],
    plugins: defaultPlugins(),
  });
  assert.ok(badRes.errors.some((e) => e.message.includes('missing a non-empty "title"')));
  assert.ok(badRes.errors.some((e) => e.message.includes('Document group "Empty"')));

  await fs.rm(tmpDir, { recursive: true, force: true });
});
