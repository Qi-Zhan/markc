import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { copyStaticAssets } from "../core/compiler.js";
import { prepareOutput } from "../core/output.js";
import { escapeHtml, renderInlineMathHtml } from "../core/parser.js";
import { assetUrl, configuredAssetPath } from "../core/static-assets.js";
import { githubRepoSlug } from "../core/site-config.js";
import type { CompileResult, MarkcConfig, WebPageIR } from "../core/types.js";
import type { TocItem } from "../plugins/toc.js";
import { buildSlidesPageHtml } from "./render-slides.js";
import { zipDirectory } from "./zip.js";

function renderThemeToggleBtn(isZh: boolean): string {
  const title = isZh ? "切换深浅色主题" : "Toggle color theme";
  return `<button class="markc-icon-btn" id="markc-theme-toggle" type="button" aria-label="Toggle color theme" title="${title}">
  <svg class="markc-icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
  <svg class="markc-icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
</button>`;
}

function renderRawDownloadBtn(isZh: boolean): string {
  const title = isZh ? "下载全套 Markdown (.zip)" : "Download all Markdown (.zip)";
  return `<a class="markc-icon-btn" href="markdown.zip" download aria-label="Download all Markdown (.zip)" title="${title}">
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
</a>`;
}

function renderNavActions(site: ResolvedSiteOptions): string {
  const isZh = site.lang.toLowerCase().startsWith("zh");
  const githubLabel = isZh ? "在 GitHub 上查看仓库" : "View repository on GitHub";
  const githubLink = site.githubRepo
    ? `<a class="markc-icon-btn markc-github-link" href="https://github.com/${site.githubRepo}" target="_blank" rel="noopener noreferrer" aria-label="${githubLabel}" title="${githubLabel}"></a>`
    : "";
  return `<div class="markc-nav-actions">
        ${githubLink}
        ${site.hasRawZip ? renderRawDownloadBtn(isZh) : ""}
        ${renderThemeToggleBtn(isZh)}
      </div>`;
}

function renderFooter(lang: string, page: "index" | "document", pager = ""): string {
  const link = '<a href="https://github.com/Qi-Zhan/markc" target="_blank" rel="noopener noreferrer">markc</a>';
  const credit = lang.toLowerCase().startsWith("zh")
    ? `${page === "index" ? "本站" : "本文档"}使用 ${link} 构建`
    : `This ${page === "index" ? "site" : "document"} was built with ${link}`;
  return `<footer class="markc-footer" id="markc-footer">
    ${pager}
    <p class="markc-credit">${credit}</p>
  </footer>`;
}

function renderTocToggleBtn(isZh: boolean): string {
  const title = isZh ? "目录" : "Table of contents";
  return `<button class="markc-icon-btn markc-toc-btn" id="markc-toc-toggle" type="button" aria-label="Toggle table of contents" title="${title}">
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="M13 8h5M13 12h5M13 16h3"/></svg>
</button>`;
}

function renderTocCloseBtn(isZh: boolean): string {
  const label = isZh ? "关闭目录" : "Close table of contents";
  return `<button class="markc-icon-btn markc-toc-close" id="markc-toc-close" type="button" aria-label="${label}">
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
</button>`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MARKC_ROOT = path.resolve(__dirname, "..");

interface ResolvedSiteOptions {
  title: string;
  brand: string;
  lang: string;
  faviconTag: string;
  indexMode: "list" | "first";
  hasRawZip: boolean;
  githubRepo?: string;
}

function faviconMime(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".ico":
      return "image/x-icon";
    default:
      return "image/png";
  }
}

function resolveSiteOptions(
  config: MarkcConfig | undefined,
  pageCount: number,
  hasRawZip: boolean,
): ResolvedSiteOptions {
  const fallbackTitle = config?.rootDir ? path.basename(config.rootDir) : "Docs";
  const title = config?.site?.title?.trim() || fallbackTitle;
  const brand = config?.site?.brand?.trim() || title;
  const lang = config?.site?.lang?.trim() || "zh-CN";
  const indexMode =
    config?.site?.index ?? (pageCount <= 1 ? "first" : "list");

  let favicon = "";
  if (config?.site?.favicon) {
    const file = path.resolve(config.rootDir, config.site.favicon);
    favicon = assetUrl(configuredAssetPath(config, file) ?? path.relative(config.rootDir, file));
  }
  const faviconTag = favicon
    ? `\n  <link rel="icon" type="${faviconMime(favicon)}" href="${escapeHtml(favicon)}" />`
    : "";

  return { title, brand, lang, faviconTag, indexMode, hasRawZip, githubRepo: githubRepoSlug(config?.site?.githubRepo) };
}

/**
 * Layer 3: Editorial Static Site Shell.
 *
 * Strictly consumes Layer 1's `WebPageIR` (`html`, `symbols`, `widgets`).
 */
function renderIndexListItems(pages: WebPageIR[]): string {
  return pages
    .map((p) => {
      const badge =
        p.layout === "slides"
          ? '<span class="markc-index-badge">SLIDES</span>'
          : "";
      return `<li><a href="${escapeHtml(p.docId)}.html"><strong>${escapeHtml(p.title)}</strong>${badge}</a></li>`;
    })
    .join("\n");
}

function renderIndexContent(pages: WebPageIR[]): string {
  if (!pages.some((p) => p.group)) {
    return `<ul class="markc-index-list">${renderIndexListItems(pages)}</ul>`;
  }

  const sections: Array<{ group?: WebPageIR["group"]; pages: WebPageIR[] }> = [];
  for (const page of pages) {
    const prev = sections[sections.length - 1];
    const sameGroup =
      prev !== undefined &&
      prev.group?.title === page.group?.title &&
      prev.group?.description === page.group?.description;
    if (sameGroup) {
      prev.pages.push(page);
    } else {
      sections.push({ group: page.group, pages: [page] });
    }
  }

  return sections
    .map(({ group, pages: groupPages }) => {
      const listHtml = `<ul class="markc-index-list">${renderIndexListItems(groupPages)}</ul>`;
      if (!group) return listHtml;
      const descHtml = group.description
        ? `\n        <p class="markc-index-group-desc">${escapeHtml(group.description)}</p>`
        : "";
      return `<section class="markc-index-group">
        <h2 class="markc-index-group-title">${escapeHtml(group.title)}</h2>${descHtml}
        ${listHtml}
      </section>`;
    })
    .join("\n      ");
}

export async function renderStaticSite(
  outDir: string,
  result: CompileResult,
  config?: MarkcConfig,
): Promise<void> {
  const webDir = path.join(outDir, "web");
  await prepareOutput(webDir);

  await copyStaticAssets(config, webDir, { files: result.assetFiles });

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

  if (result.pages.some((p) => p.layout === "slides")) {
    await fs.copyFile(
      path.join(MARKC_ROOT, "web/slides.css"),
      path.join(webDir, "slides.css"),
    );
    await fs.copyFile(
      path.join(MARKC_ROOT, "web/slides.js"),
      path.join(webDir, "slides.js"),
    );
  }

  await fs.cp(path.join(MARKC_ROOT, "web/fonts"), path.join(webDir, "fonts"), {
    recursive: true,
  });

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

  let hasRawZip = false;
  const rawDir = path.join(outDir, "raw");
  try {
    const stat = await fs.stat(rawDir);
    if (stat.isDirectory()) {
      const count = await zipDirectory(
        rawDir,
        path.join(webDir, "markdown.zip"),
        "markdown",
      );
      hasRawZip = count > 0;
    }
  } catch {
    // Non-fatal if raw directory wasn't emitted
  }

  const site = resolveSiteOptions(config, result.pages.length, hasRawZip);

  for (const page of result.pages) {
    const html = buildPageHtml(page, result.pages, site);
    await fs.writeFile(path.join(webDir, `${page.docId}.html`), html, "utf8");
  }

  if (site.indexMode === "first" && result.pages.length > 0) {
    const firstHtml = buildPageHtml(result.pages[0]!, result.pages, site);
    await fs.writeFile(path.join(webDir, "index.html"), firstHtml, "utf8");
    return;
  }

  const navActions = renderNavActions(site);
  const indexContent = renderIndexContent(result.pages);

  const indexHtml = `<!doctype html>
<html lang="${escapeHtml(site.lang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(site.title)}</title>${site.faviconTag}
  <link rel="stylesheet" href="katex.min.css" />
  <link rel="stylesheet" href="theme.css" />
</head>
<body>
  <nav class="markc-nav">
    <div class="markc-nav-inner">
      <div class="markc-nav-links">
        <a class="markc-brand" href="index.html">${escapeHtml(site.brand)}</a>
      </div>
      ${navActions}
    </div>
  </nav>
  <main class="markc-shell is-single">
    <article class="markc-article">
      <h1>${escapeHtml(site.title)}</h1>
      ${indexContent}
    </article>
  </main>
  ${renderFooter(site.lang, "index")}
  <script id="markc-page-data" type="application/json">{}</script>
  <script src="bus.js"></script>
  <script src="shell.js"></script>
</body>
</html>
`;
  await fs.writeFile(path.join(webDir, "index.html"), indexHtml, "utf8");
}

/** Renders the optional TOC produced by `tocPlugin` (`page.widgets["toc"]`). */
function renderTocWidget(page: WebPageIR, isZh: boolean): string {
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

  const heading = isZh ? "目录" : "Contents";
  const ariaLabel = isZh ? "目录" : "Table of contents";

  return `<aside class="markc-toc" id="markc-toc" aria-label="${ariaLabel}">
    <div class="markc-toc-header">
      <span class="markc-toc-title">${heading}</span>
      ${renderTocCloseBtn(isZh)}
    </div>
    <ul>${listHtml}</ul>
  </aside>`;
}

/** Renders a restrained editorial prev/next chapter pager at the bottom of multi-doc pages. */
function renderPagePager(
  page: WebPageIR,
  allPages: WebPageIR[],
  isZh: boolean,
): string {
  if (allPages.length <= 1) return "";
  const idx = allPages.findIndex((p) => p.docId === page.docId);
  if (idx === -1) return "";

  const prev = idx > 0 ? allPages[idx - 1]! : null;
  const next = idx < allPages.length - 1 ? allPages[idx + 1]! : null;
  if (!prev && !next) return "";

  const prevLabel = isZh ? "上一章" : "Previous";
  const nextLabel = isZh ? "下一章" : "Next";
  const navLabel = isZh ? "章节导航" : "Chapter navigation";

  const prevHtml = prev
    ? `<a class="markc-pager-link is-prev" href="${escapeHtml(prev.docId)}.html" rel="prev">
        <span class="markc-pager-label"><span class="markc-pager-arrow" aria-hidden="true">←</span> ${prevLabel}</span>
        <span class="markc-pager-title">${escapeHtml(prev.title)}</span>
      </a>`
    : "";

  const nextHtml = next
    ? `<a class="markc-pager-link is-next" href="${escapeHtml(next.docId)}.html" rel="next">
        <span class="markc-pager-label">${nextLabel} <span class="markc-pager-arrow" aria-hidden="true">→</span></span>
        <span class="markc-pager-title">${escapeHtml(next.title)}</span>
      </a>`
    : "";

  return `<nav class="markc-pager" aria-label="${navLabel}">
      ${prevHtml}
      ${nextHtml}
    </nav>`;
}

function buildPageHtml(
  page: WebPageIR,
  allPages: WebPageIR[],
  site: ResolvedSiteOptions,
): string {
  if (page.layout === "slides") {
    return buildSlidesPageHtml(page, {
      title: site.title,
      brand: site.brand,
      lang: site.lang,
      faviconTag: site.faviconTag,
      hasIndexLink: site.indexMode === "list" && allPages.length > 1,
      githubRepo: site.githubRepo,
    });
  }

  const isZh = site.lang.toLowerCase().startsWith("zh");
  const navActions = renderNavActions(site);

  const tocHtml = renderTocWidget(page, isZh);
  const pagerHtml = renderPagePager(page, allPages, isZh);
  const hasToc = Boolean(tocHtml);
  const shellClass = hasToc ? "markc-shell" : "markc-shell is-single";

  // Escape `<` as `\u003c` to prevent case-insensitive `</SCRIPT>` breakout
  const embeddedPayload = JSON.stringify({
    docId: page.docId,
    symbols: page.symbols,
    widgets: page.widgets,
  }).replaceAll("<", "\\u003c");

  const widgetScripts = Array.isArray(page.widgets["widgetScripts"])
    ? (page.widgets["widgetScripts"] as string[])
        .map((src) => `\n  <script type="module" src="${escapeHtml(src)}"></script>`)
        .join("")
    : "";

  const pageTitle =
    page.title === site.title ? page.title : `${page.title} · ${site.title}`;

  return `<!doctype html>
<html lang="${escapeHtml(site.lang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(pageTitle)}</title>${site.faviconTag}
  <link rel="stylesheet" href="katex.min.css" />
  <link rel="stylesheet" href="theme.css" />
</head>
<body>
  <nav class="markc-nav">
    <div class="markc-nav-inner">
      <div class="markc-nav-links">
        ${hasToc ? renderTocToggleBtn(isZh) : ""}
        <a class="markc-brand" href="index.html">${escapeHtml(site.brand)}</a>
      </div>
      ${navActions}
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
  ${renderFooter(site.lang, "document", pagerHtml)}
  <script id="markc-page-data" type="application/json">${embeddedPayload}</script>
  <script src="bus.js"></script>
  <script src="shell.js"></script>${widgetScripts}
</body>
</html>
`;
}
