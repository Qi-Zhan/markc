import { visit } from "unist-util-visit";

import {
  escapeHtml,
  extractText,
  renderInlineMathHtml,
  slugify,
} from "../core/parser.js";
import type { DocContext, DocPlugin } from "../core/types.js";

const EXPLICIT_ID_RE = /\s*\{#([A-Za-z0-9_:-]+)\}\s*$/;

/**
 * Strips an optional trailing `{#custom-id}` from a heading AST node
 * and returns the extracted local ID (or null if none was specified).
 */
function stripExplicitHeadingId(headingNode: any): string | null {
  const children = headingNode.children;
  if (!Array.isArray(children) || children.length === 0) return null;

  const last = children[children.length - 1];
  if (last?.type !== "text" || typeof last.value !== "string") return null;

  const match = last.value.match(EXPLICIT_ID_RE);
  if (!match) return null;

  last.value = last.value.replace(EXPLICIT_ID_RE, "");
  return match[1];
}

/** Extracts clean readable prose from a paragraph (skipping raw inline directive keys & HTML). */
function extractSummaryText(node: any): string {
  if (!node) return "";
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
  if (node.type === "inlineMath") return `$${node.value ?? ""}$`;
  if (node.type === "textDirective") {
    // Keep custom display label if `:ref[Label]{to="..."}`, otherwise omit raw key
    return node.attributes?.to ? extractText(node) : "";
  }
  if (node.type === "html" || node.type === "image") return "";
  if (Array.isArray(node.children)) {
    return node.children.map(extractSummaryText).join("");
  }
  return "";
}

/**
 * Built-in plugin: registers every Markdown heading as a Symbol and populates `ctx.toc`.
 *
 * Syntax supported:
 *   ## 22. 顺流而下 {#step22}
 */
export function headingsPlugin(): DocPlugin {
  return {
    name: "headings",

    collect(ctx: DocContext, ast: any) {
      const topChildren: any[] = Array.isArray(ast.children) ? ast.children : [];

      // Pre-scan for H1 so headings appearing before H1 still get the real document title
      if (ctx.title === ctx.docId) {
        const h1 = topChildren.find((n) => n.type === "heading" && n.depth === 1);
        if (h1) {
          const h1Title = extractText(h1).replace(EXPLICIT_ID_RE, "").trim();
          if (h1Title) ctx.title = h1Title;
        }
      }

      const implicitSlugCounts = new Map<string, number>();

      for (let i = 0; i < topChildren.length; i++) {
        const node = topChildren[i];
        if (node.type !== "heading") continue;

        const explicitId = stripExplicitHeadingId(node);
        const title = extractText(node).trim();
        if (!title) continue;

        let localId = explicitId ?? slugify(title);
        if (!localId) continue;

        // Auto-disambiguate implicit duplicate heading slugs (explicit `{#id}` duplicates still error)
        if (!explicitId) {
          const prev = implicitSlugCounts.get(localId) ?? 0;
          implicitSlugCounts.set(localId, prev + 1);
          if (prev > 0) {
            localId = `${localId}-${prev + 1}`;
          }
        }

        node.data = { ...node.data, markcLocalId: localId };

        // Grab the first non-empty prose paragraph immediately under this heading
        let summary = "";
        for (let j = i + 1; j < topChildren.length; j++) {
          const sibling = topChildren[j];
          if (sibling.type === "heading") break;
          if (sibling.type !== "paragraph") break;
          const candidate = extractSummaryText(sibling).trim();
          if (candidate) {
            summary = candidate;
            break;
          }
        }
        const chars = [...summary];
        if (chars.length > 180) {
          summary = chars.slice(0, 180).join("") + "…";
        }

        const fullId = `${ctx.docId}#${localId}`;
        const previewHtml = [
          `<div class="markc-card-kicker">${escapeHtml(ctx.title)}</div>`,
          `<div class="markc-card-title">${escapeHtml(title)}</div>`,
          summary
            ? `<p class="markc-card-body">${renderInlineMathHtml(summary)}</p>`
            : "",
        ].join("");

        ctx.symbols.register(
          {
            id: fullId,
            docId: ctx.docId,
            localId,
            kind: "heading",
            title,
            summary,
            previewHtml,
            url: `${ctx.docId}.html#${localId}`,
            meta: { rawSlug: slugify(title) },
          },
          node.position?.start?.line,
        );
      }
    },

    transformWeb(ctx: DocContext, ast: any) {
      visit(ast, "heading", (node: any) => {
        const localId = node.data?.markcLocalId;
        if (!localId) return;

        node.data = {
          ...node.data,
          hProperties: {
            ...(node.data?.hProperties ?? {}),
            id: localId,
            "data-markc-symbol": `${ctx.docId}#${localId}`,
          },
        };
      });
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "heading", (node: any) => {
        if (node.data?.markcLocalId) {
          delete node.data.markcLocalId;
        }
      });
    },
  };
}
