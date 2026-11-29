import { CONTINUE, visit } from "unist-util-visit";

import {
  escapeHtml,
  extractText,
  renderInlineMathHtml,
} from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext, DocPlugin } from "../core/types.js";

function extractMathAwareText(node: any): string {
  if (!node) return "";
  if (node.type === "inlineMath") return `$${node.value ?? ""}$`;
  if (typeof node.value === "string") return node.value;
  if (Array.isArray(node.children)) {
    return node.children.map(extractMathAwareText).join("");
  }
  return "";
}

/**
 * General collapsible container plugin: `:::fold[Title]` (alias `:::details[Title]`).
 *
 * Orthogonal to specific block types — can wrap prose, equations, tables,
 * diagrams, charts, algorithms, or code blocks uniformly.
 *
 * Attributes:
 *   - `id`: optional anchor/symbol ID (referenced targets auto-open on navigation)
 *   - `open`: `"true"` (or bare flag) to render expanded by default
 */
export function foldPlugin(): DocPlugin {
  return {
    name: "fold",
    handles: { container: ["fold", "details"] },

    collect(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any) => {
        if (node.name !== "fold" && node.name !== "details") return;

        let customTitle = "";
        if (node.children?.[0]?.data?.directiveLabel) {
          customTitle = extractMathAwareText(node.children[0]).trim();
        }
        const title = customTitle || "Details";
        const localId: string | undefined = node.attributes?.id;
        const openAttr = node.attributes?.open;
        const isOpen = openAttr === "" || openAttr === "true" || openAttr === true;

        node.data = {
          ...node.data,
          foldTitle: title,
          foldId: localId,
          foldOpen: isOpen,
        };

        if (localId) {
          const bodyNodes = (node.children ?? []).filter(
            (c: any) => !c.data?.directiveLabel,
          );
          const rawSummary = bodyNodes.map(extractText).join(" ").trim();
          const summary = [...rawSummary].slice(0, 180).join("");
          ctx.symbols.register(
            {
              id: `${ctx.docId}#${localId}`,
              docId: ctx.docId,
              localId,
              kind: "callout",
              title,
              summary,
              previewHtml: [
                `<div class="markc-card-kicker">Details</div>`,
                `<div class="markc-card-title">${renderInlineMathHtml(title)}</div>`,
                `<p class="markc-card-body">${renderInlineMathHtml(summary)}</p>`,
              ].join(""),
              url: `${ctx.docId}.html#${localId}`,
            },
            node.position?.start?.line,
          );
        }
      });
    },

    transformWeb(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any) => {
        if (node.name !== "fold" && node.name !== "details") return;

        const title: string = node.data?.foldTitle ?? "Details";
        const localId: string | undefined = node.data?.foldId;
        const isOpen: boolean = Boolean(node.data?.foldOpen);
        const body = (node.children ?? []).filter(
          (c: any) => !c.data?.directiveLabel,
        );

        node.children = [
          {
            type: "html",
            value: `<summary class="markc-fold-summary"><span class="markc-fold-caret" aria-hidden="true"></span><span class="markc-fold-title">${renderInlineMathHtml(title)}</span></summary>`,
          },
          ...body,
        ];

        node.data = {
          ...node.data,
          hName: "details",
          hProperties: {
            className: ["markc-fold"],
            ...(isOpen ? { open: true } : {}),
            ...(localId
              ? { id: localId, "data-markc-symbol": `${ctx.docId}#${localId}` }
              : {}),
          },
        };
      });
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any, index, parent) => {
        if (
          (node.name !== "fold" && node.name !== "details") ||
          !parent ||
          typeof index !== "number"
        ) {
          return;
        }
        const title: string = node.data?.foldTitle ?? "Details";
        const isOpen: boolean = Boolean(node.data?.foldOpen);
        const localId: string | undefined = node.data?.foldId;
        const body = (node.children ?? []).filter(
          (c: any) => !c.data?.directiveLabel,
        );

        const openAttr = isOpen ? " open" : "";
        const replacement: any[] = [
          ...(localId ? [rawAnchor(localId)] : []),
          {
            type: "html",
            value: `<details${openAttr}>\n<summary>${escapeHtml(title)}</summary>`,
          },
          ...body,
          { type: "html", value: "</details>" },
        ];
        parent.children.splice(index, 1, ...replacement);
        return [CONTINUE, index + 1];
      });
    },
  };
}
