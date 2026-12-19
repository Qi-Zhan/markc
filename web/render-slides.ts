import { escapeHtml } from "../core/parser.js";
import type { WebPageIR } from "../core/types.js";

export interface SlidesRenderSiteInfo {
  title: string;
  brand: string;
  lang: string;
  faviconTag: string;
  hasIndexLink: boolean;
  githubRepo?: string;
}

/**
 * Layer 3: Presentation Deck Shell (`web/render-slides.ts`).
 *
 * Strictly consumes Layer 1's `WebPageIR` (`layout: "slides"`), reusing
 * `theme.css` tokens and `bus.js` interactive primitives while providing a
 * zero-dependency 16:9 presentation stage + one-click Handout/Reading mode.
 */
export function buildSlidesPageHtml(
  page: WebPageIR,
  site: SlidesRenderSiteInfo,
): string {
  const isZh = site.lang.toLowerCase().startsWith("zh");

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

  const rawTransition = page.frontmatter.transition;
  const transition =
    rawTransition === "fade" || rawTransition === "none" ? rawTransition : "slide";

  const labels = isZh
    ? {
        deck: "幻灯片演示",
        backIndex: "返回目录",
        prev: "上一页 (←)",
        next: "下一页 (→)",
        overview: "总览 (O)",
        overviewTitle: "幻灯片总览",
        closeOverview: "退出总览 (Esc)",
        viewRead: "切换到讲义阅读模式 (V)",
        viewPresent: "切换回演示模式 (V)",
        theme: "切换深浅色主题",
        fullscreen: "全屏 (F)",
        print: "打印 / 导出 PDF",
        notes: "显示/隐藏讲稿备注 (N)",
        helpTitle: "快捷键",
        helpClose: "关闭",
        helpRows: [
          ["→ / Space / J / L", "下一页 / 推进步进"],
          ["← / K / H", "上一页 / 回退步进"],
          ["Shift + ← / →", "跳过步进直接切页"],
          ["数字 + Enter", "直达指定页码"],
          ["O / Esc", "打开 / 关闭总览网格"],
          ["V", "演示模式 ↔ 讲义阅读模式"],
          ["F / B", "全屏 / 黑屏"],
          ["N / ?", "切换备注 / 快捷键帮助"],
        ],
      }
    : {
        deck: "Slide deck",
        backIndex: "Back to index",
        prev: "Previous (←)",
        next: "Next (→)",
        overview: "Overview (O)",
        overviewTitle: "Slide Overview",
        closeOverview: "Close overview (Esc)",
        viewRead: "Switch to handout reading view (V)",
        viewPresent: "Switch to presentation view (V)",
        theme: "Toggle color theme",
        fullscreen: "Fullscreen (F)",
        print: "Print / Export PDF",
        notes: "Toggle speaker notes (N)",
        helpTitle: "Keyboard Shortcuts",
        helpClose: "Close",
        helpRows: [
          ["→ / Space / J / L", "Next slide / reveal step"],
          ["← / K / H", "Previous slide / step"],
          ["Shift + ← / →", "Skip steps to next/prev slide"],
          ["Digits + Enter", "Jump directly to slide #"],
          ["O / Esc", "Toggle overview grid"],
          ["V", "Presentation ↔ Handout view"],
          ["F / B", "Fullscreen / Blackout"],
          ["N / ?", "Speaker notes / Shortcuts"],
        ],
      };

  const slidesMeta = page.widgets["slides"] as
    | { count?: number; hasNotes?: boolean }
    | undefined;
  const totalCount = slidesMeta?.count ?? 1;
  const hasNotes = Boolean(slidesMeta?.hasNotes);

  const backLinkHtml = site.hasIndexLink
    ? `<a class="markc-slides-home" href="index.html" title="${labels.backIndex}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
      <span>${escapeHtml(site.brand)}</span>
    </a>`
    : "";

  return `<!doctype html>
<html lang="${escapeHtml(site.lang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(pageTitle)}</title>${site.faviconTag}
  <link rel="stylesheet" href="katex.min.css" />
  <link rel="stylesheet" href="theme.css" />
  <link rel="stylesheet" href="slides.css" />
</head>
<body class="markc-slides-mode no-transition" data-slide-view="present" data-slide-transition="${transition}"${hasNotes ? ' data-has-notes="true"' : ""}>
  ${backLinkHtml}

  <div class="markc-overview-bar" id="markc-overview-bar" hidden>
    <span class="markc-overview-title">${labels.overviewTitle}</span>
    <span class="markc-overview-hint">${escapeHtml(page.title)}</span>
    <button class="markc-hud-btn" id="markc-overview-close" type="button" title="${labels.closeOverview}" aria-label="${labels.closeOverview}">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
    </button>
  </div>

  <div class="markc-slides-viewport" id="markc-slides-viewport">
    <main class="markc-deck" id="markc-deck" aria-label="${labels.deck}">
      ${page.html}
    </main>
  </div>

  <div class="markc-slides-hud" id="markc-slides-hud" role="toolbar" aria-label="${labels.deck}">
    <div class="markc-hud-tools">
      <button class="markc-hud-btn" id="markc-slide-prev" type="button" title="${labels.prev}" aria-label="${labels.prev}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
      </button>
      <button class="markc-hud-btn" id="markc-slide-next" type="button" title="${labels.next}" aria-label="${labels.next}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
      </button>
      <span class="markc-hud-sep" aria-hidden="true"></span>
      <button class="markc-hud-btn" id="markc-slides-overview-btn" type="button" title="${labels.overview}" aria-label="${labels.overview}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
      </button>
      <button class="markc-hud-btn" id="markc-slides-view-btn" type="button" data-label-read="${labels.viewRead}" data-label-present="${labels.viewPresent}" title="${labels.viewRead}" aria-label="${labels.viewRead}">
        <svg class="markc-icon-read" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>
        <svg class="markc-icon-present" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
      </button>
      <button class="markc-hud-btn" id="markc-theme-toggle" type="button" title="${labels.theme}" aria-label="${labels.theme}">
        <svg class="markc-icon-moon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
        <svg class="markc-icon-sun" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
      </button>
      <button class="markc-hud-btn" id="markc-slides-fullscreen-btn" type="button" title="${labels.fullscreen}" aria-label="${labels.fullscreen}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
      </button>
    </div>
    <button class="markc-slide-counter" id="markc-slide-counter" type="button" title="${labels.overview}" aria-live="polite">1 / ${totalCount}</button>
  </div>

  <div class="markc-slides-progress" aria-hidden="true">
    <div class="markc-slides-progress-fill" id="markc-slides-progress-fill"></div>
  </div>

  <div class="markc-slides-blackout" id="markc-slides-blackout" hidden></div>

  <div class="markc-jump-toast" id="markc-jump-toast" hidden aria-live="polite"></div>

  <div class="markc-help-modal" id="markc-help-modal" hidden role="dialog" aria-modal="true" aria-label="${labels.helpTitle}">
    <div class="markc-help-panel">
      <div class="markc-help-head">
        <strong>${labels.helpTitle}</strong>
        <button class="markc-hud-btn" id="markc-help-close" type="button" aria-label="${labels.helpClose}">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <ul class="markc-help-list">
        ${labels.helpRows.map(([k, d]) => `<li><span>${d}</span><kbd>${escapeHtml(k)}</kbd></li>`).join("\n        ")}
      </ul>
    </div>
  </div>

  <script id="markc-page-data" type="application/json">${embeddedPayload}</script>
  <script src="bus.js"></script>
  <script src="slides.js"></script>${widgetScripts}
</body>
</html>`;
}
