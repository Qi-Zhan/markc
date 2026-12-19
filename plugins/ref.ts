import { visit } from "unist-util-visit";

import { resolveSymbol, symbolUrls } from "../core/document-links.js";
import { escapeHtml, extractText } from "../core/parser.js";
import type { DocContext, DocPlugin } from "../core/types.js";

function parseRefTarget(node: any): { target: string; customLabel?: string } {
  const attrTarget = node.attributes?.to;
  const innerText = extractText(node).trim();

  if (typeof attrTarget === "string" && attrTarget.trim().length > 0) {
    return { target: attrTarget.trim(), customLabel: innerText || undefined };
  }
  return { target: innerText };
}

/**
 * Cross-reference plugin (`:ref[...]`).
 *
 * Examples:
 *   :ref[step22]                             -> local symbol in current doc
 *   :ref[model#kv-cache]                     -> cross-document symbol
 *   :ref[KV Cache 账本]{to="model#kv-cache"} -> custom display text
 */
export function refPlugin(): DocPlugin {
  return {
    name: "ref",
    handles: { text: ["ref"] },

    resolve(ctx: DocContext, ast: any) {
      visit(ast, "textDirective", (node: any) => {
        if (node.name !== "ref") return;

        const { target, customLabel } = parseRefTarget(node);
        const entry = resolveSymbol(ctx, target, node.position?.start?.line);

        if (!entry) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "ref",
            message: `Unresolved reference ":ref[${target}]"`,
            line: node.position?.start?.line,
          });
          return;
        }

        ctx.referencedSymbols.add(entry.id);
        node.data = {
          ...node.data,
          resolvedSymbolId: entry.id,
          resolvedLabel: customLabel ?? entry.title,
        };
      });
    },

    transformWeb(ctx: DocContext, ast: any) {
      visit(ast, "textDirective", (node: any, index, parent) => {
        if (node.name !== "ref" || !parent || typeof index !== "number") return;

        const fullId: string | undefined = node.data?.resolvedSymbolId;
        const entry = fullId ? ctx.symbols.get(fullId) : undefined;
        if (!entry) return;

        const label = node.data?.resolvedLabel ?? entry.title;
        const href = entry.docId === "bib" ? entry.url : symbolUrls(ctx, entry).html;
        parent.children[index] = {
          type: "html",
          value: `<a class="markc-ref" href="${escapeHtml(href)}" data-markc-ref="${escapeHtml(entry.id)}">${escapeHtml(label)}</a>`,
        };
      });
    },

    transformRaw(ctx: DocContext, ast: any) {
      visit(ast, "textDirective", (node: any, index, parent) => {
        if (node.name !== "ref" || !parent || typeof index !== "number") return;

        const fullId: string | undefined = node.data?.resolvedSymbolId;
        const entry = fullId ? ctx.symbols.get(fullId) : undefined;
        if (!entry) return;

        const label = node.data?.resolvedLabel ?? entry.title;

        if (entry.docId === "bib") {
          parent.children[index] = entry.url.startsWith("http")
            ? { type: "link", url: entry.url, children: [{ type: "text", value: label }] }
            : { type: "text", value: label };
          return;
        }

        parent.children[index] = {
          type: "link",
          url: symbolUrls(ctx, entry).md,
          children: [{ type: "text", value: label }],
        };
      });
    },
  };
}
