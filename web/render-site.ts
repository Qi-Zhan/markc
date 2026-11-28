import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { copyStaticAssets } from "../core/compiler.js";
import { escapeHtml, renderInlineMathHtml } from "../core/parser.js";
import type { CompileResult, MarkcConfig, WebPageIR } from "../core/types.js";
import type { TocItem } from "../plugins/toc.js";

const THEME_TOGGLE_BTN = `<button class="markc-icon-btn" id="markc-theme-toggle" type="button" aria-label="Toggle color theme" title="切换深浅色主题">
  <svg class="markc-icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
  <svg class="markc-icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
</button>`;

const TOC_TOGGLE_BTN = `<button class="markc-icon-btn markc-toc-btn" id="markc-toc-toggle" type="button" aria-label="Toggle table of contents" title="目录">
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="M13 8h5M13 12h5M13 16h3"/></svg>
</button>`;

const TOC_CLOSE_BTN = `<button class="markc-icon-btn markc-toc-close" id="markc-toc-close" type="button" aria-label="Close table of contents">
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
</button>`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MARKC_ROOT = path.resolve(__dirname, "..");

/**
 * Layer 3: Editorial Static Site Shell.
 *
 * Strictly consumes Layer 1's `WebPageIR` (`html`, `symbols`, `widgets`).
 */
export async function renderStaticSite(
  outDir: string,
  result: CompileResult,
  config?: MarkcConfig,
): Promise<void> {
  const webDir = path.join(outDir, "web");
  await fs.mkdir(webDir, { recursive: true });

  await copyStaticAssets(config, webDir);

  await fs.copyFile(
    path.join(MARKC_ROOT, "runtime/bus.js"),
    path.join(webDir, "bus.js"),
  );
  await fs.copyFile(
    path.join(MARKC_ROOT, "web/shell.js"),
    path.join(webDir, "shell.js"),
  );
  await fs.copyFile(
    path.join(MARKC_ROOT, "web/theme.css"),
    path.join(webDir, "theme.css"),
  );

  const katexDist = path.join(MARKC_ROOT, "node_modules/katex/dist");
  try {
    await fs.copyFile(
      path.join(katexDist, "katex.min.css"),
      path.join(webDir, "katex.min.css"),
    );
    await fs.cp(path.join(katexDist, "fonts"), path.join(webDir, "fonts"), {
      recursive: true,
    });
  } catch {
    // Non-fatal if katex assets aren't present
  }

  for (const page of result.pages) {
    const html = buildPageHtml(page, result.pages);
    await fs.writeFile(path.join(webDir, `${page.docId}.html`), html, "utf8");
  }

  const indexItems = result.pages
    .map(
      (p) =>
        `<li><a href="${escapeHtml(p.docId)}.html"><strong>${escapeHtml(p.title)}</strong><span class="markc-index-id">${escapeHtml(p.docId)}</span></a></li>`,
    )
    .join("\n");

  const indexHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>markc · 从零开始的 AI Infra</title>
  <link rel="stylesheet" href="katex.min.css" />
  <link rel="stylesheet" href="theme.css" />
</head>
<body>
  <nav class="markc-nav">
    <div class="markc-nav-inner">
      <div class="markc-nav-links">
        <a class="markc-brand" href="index.html">markc</a>
      </div>
      ${THEME_TOGGLE_BTN}
    </div>
  </nav>
  <main class="markc-shell is-single">
    <article class="markc-article">
      <h1>从零开始的 AI Infra</h1>
      <p>以下页面由同一份 Markdown 源文件经 <code>markc</code> 双端编译生成（交互 Web 位于 <code>dist/web/</code>，纯净 Raw Markdown 位于 <code>dist/raw/</code>）：</p>
      <ul class="markc-index-list">${indexItems}</ul>
    </article>
  </main>
  <script id="markc-page-data" type="application/json">{}</script>
  <script src="bus.js"></script>
  <script src="shell.js"></script>
</body>
</html>
`;
  await fs.writeFile(path.join(webDir, "index.html"), indexHtml, "utf8");
}

/** Renders the optional TOC produced by `tocPlugin` (`page.widgets["toc"]`). */
function renderTocWidget(page: WebPageIR): string {
  const tocWidget = page.widgets["toc"] as
    | { minDepth?: number; items?: TocItem[] }
    | undefined;
  const items = tocWidget?.items;
  if (!Array.isArray(items) || items.length === 0) return "";

  const baseDepth = tocWidget?.minDepth ?? 2;
  const listHtml = items
    .map((item) => {
      const indent = Math.max(0, item.depth - baseDepth);
      const cls = indent > 0 ? ' class="is-sub"' : "";
      return `<li${cls}><a href="#${escapeHtml(item.id)}">${renderInlineMathHtml(item.text)}</a></li>`;
    })
    .join("");

  return `<aside class="markc-toc" id="markc-toc" aria-label="Table of contents">
    <div class="markc-toc-header">
      <span class="markc-toc-title">Contents</span>
      ${TOC_CLOSE_BTN}
    </div>
    <ul>${listHtml}</ul>
  </aside>`;
}

function buildPageHtml(page: WebPageIR, allPages: WebPageIR[]): string {
  const navLinks = allPages
    .map((p) => {
      const cls = p.docId === page.docId ? ' class="is-active"' : "";
      return `<a href="${escapeHtml(p.docId)}.html"${cls}>${escapeHtml(p.docId)}</a>`;
    })
    .join("\n");

  const tocHtml = renderTocWidget(page);
  const hasToc = Boolean(tocHtml);
  const shellClass = hasToc ? "markc-shell" : "markc-shell is-single";

  // Escape `<` as `\u003c` to prevent case-insensitive `</SCRIPT>` breakout
  const embeddedPayload = JSON.stringify({
    docId: page.docId,
    symbols: page.symbols,
    widgets: page.widgets,
  }).replaceAll("<", "\\u003c");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(page.title)}</title>
  <link rel="stylesheet" href="katex.min.css" />
  <link rel="stylesheet" href="theme.css" />
</head>
<body>
  <nav class="markc-nav">
    <div class="markc-nav-inner">
      <div class="markc-nav-links">
        ${hasToc ? TOC_TOGGLE_BTN : ""}
        <a class="markc-brand" href="index.html">markc</a>
        ${navLinks}
      </div>
      ${THEME_TOGGLE_BTN}
    </div>
    <div class="markc-progress" id="markc-progress"></div>
  </nav>
  ${hasToc ? '<div class="markc-toc-backdrop" id="markc-toc-backdrop" hidden></div>' : ""}
  <main class="${shellClass}">
    ${tocHtml}
    <article class="markc-article">
      ${page.html}
    </article>
    ${hasToc ? '<div class="markc-rail-spacer" aria-hidden="true"></div>' : ""}
  </main>
  <script id="markc-page-data" type="application/json">${embeddedPayload}</script>
  <script src="bus.js"></script>
  <script src="shell.js"></script>
</body>
</html>
`;
}
