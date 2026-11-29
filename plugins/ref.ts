import { visit } from "unist-util-visit";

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
        const entry = ctx.symbols.resolve(target, ctx.docId);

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
        let href = entry.url;
        if (entry.docId === ctx.docId) {
          href = `#${entry.localId}`;
        } else if (entry.docId !== "bib") {
          href = `${entry.docId}.html#${entry.localId}`;
        }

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

        const rawHash =
          entry.kind === "heading" && typeof entry.meta?.rawSlug === "string" && entry.meta.rawSlug
            ? `#${entry.meta.rawSlug}`
            : entry.kind === "heading"
              ? `#${entry.localId}`
              : "";

        if (entry.docId === ctx.docId) {
          parent.children[index] = {
            type: "link",
            url: rawHash || `#${entry.localId}`,
            children: [{ type: "text", value: label }],
          };
          return;
        }

        if (ctx.config.baseUrl) {
          const base = ctx.config.baseUrl.replace(/\/$/, "");
          parent.children[index] = {
            type: "link",
            url: `${base}/${entry.docId}.html#${entry.localId}`,
            children: [{ type: "text", value: label }],
          };
        } else {
          parent.children[index] = {
            type: "link",
            url: `${entry.docId}.md${rawHash}`,
            children: [{ type: "text", value: label }],
          };
        }
      });
    },
  };
}
