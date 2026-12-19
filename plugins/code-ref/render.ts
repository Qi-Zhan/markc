import { codeToHtml } from "shiki";

import { escapeHtml } from "../../core/parser.js";

export interface ResolvedCodeSlice {
  code: string;
  lang: string;
  displayPath: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  localId?: string;
  /** 1-based line numbers inside `code` that remain visible by default when `focus` is set. */
  focusedLines?: Set<number>;
}

/** Crisp 14x14 Rust mdBook-style eye / eye-off icons for toggling hidden lines. */
const FOLD_ICON_SVG =
  '<svg class="markc-code-icon-expand" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>' +
  '<svg class="markc-code-icon-collapse" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>';

export async function renderCodeSlice(docId: string, slice: ResolvedCodeSlice, label?: string): Promise<string> {
  const localId = slice.localId;
  const focusedLines = slice.focusedLines;

  const lineTransformer = {
    line(this: any, hastLine: any, lineNumber: number) {
      hastLine.properties["data-line"] = String(lineNumber);
      if (localId) {
        const localLineId = `${localId}:L${lineNumber}`;
        hastLine.properties.id = localLineId;
        hastLine.properties["data-markc-symbol"] =
          `${docId}#${localLineId}`;
      }
      if (focusedLines && !focusedLines.has(lineNumber)) {
        this.addClassToHast(hastLine, "is-folded");
      }
    },
    code(hastCode: any) {
      if (!focusedLines) return;
      // Drop inter-line text ("\n") nodes so `display: none` folded lines leave zero blank gaps
      hastCode.children = (hastCode.children ?? []).filter(
        (child: any) => child.type === "element",
      );
    },
  };

  // Use Shiki dual-themes (CSS variables) so dark mode needs zero CSS invert hacks
  const highlight = (lang: string) => codeToHtml(slice.code, {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: "light",
    transformers: [lineTransformer],
  });
  const highlighted = await highlight(slice.lang).catch(() => highlight("text"));

  const idAttr = slice.localId
    ? ` id="${escapeHtml(slice.localId)}" data-markc-symbol="${escapeHtml(`${docId}#${slice.localId}`)}"`
    : "";
  const focusClass = focusedLines ? " has-focus" : "";
  const toggleBtn = focusedLines
    ? `<button type="button" class="markc-code-toggle" aria-expanded="false" aria-label="Show full code" title="展开全部 (${slice.lineCount} 行)" data-title-expand="展开全部 (${slice.lineCount} 行)" data-title-collapse="收起折叠行">${FOLD_ICON_SVG}</button>`
    : "";

  const headerInner = label
    ? `<span>${escapeHtml(label)}</span><span class="markc-code-meta"><span class="markc-code-path">${escapeHtml(slice.displayPath)}</span>${toggleBtn}</span>`
    : `<span class="markc-code-path">${escapeHtml(slice.displayPath)}</span>${toggleBtn ? `<span class="markc-code-meta">${toggleBtn}</span>` : ""}`;

  return [
    `<figure class="markc-code${focusClass}"${idAttr}>`,
    `  <figcaption class="markc-code-header">${headerInner}</figcaption>`,
    `  ${highlighted}`,
    `</figure>`,
  ].join("\n");
}
