import { visit } from "unist-util-visit";

function extractTocLabel(node: any): string {
  if (!node) return "";
  if (node.type === "inlineMath") return `$${node.value ?? ""}$`;
  if (typeof node.value === "string") return node.value;
  if (Array.isArray(node.children)) {
    return node.children.map(extractTocLabel).join("");
  }
  return "";
}
import type { DocContext, DocPlugin } from "../core/types.js";

export interface TocItem {
  depth: number;
  id: string;
  text: string;
}

export interface TocPluginOptions {
  minDepth?: number;
  maxDepth?: number;
}

/**
 * Optional Table-of-Contents plugin.
 *
 * Collects heading entries (after `headingsPlugin` assigns IDs) into
 * `ctx.widgets["toc"]` so Layer 1 core stays completely unaware of TOC UI,
 * and Layer 3 never needs brittle HTML regex scraping.
 */
export function tocPlugin(options: TocPluginOptions = {}): DocPlugin {
  const minDepth = options.minDepth ?? 2;
  const maxDepth = options.maxDepth ?? 3;

  return {
    name: "toc",

    resolve(ctx: DocContext, ast: any) {
      const items: TocItem[] = [];

      visit(ast, "heading", (node: any) => {
        const depth: number = node.depth;
        if (depth < minDepth || depth > maxDepth) return;

        const id: string | undefined = node.data?.markcLocalId;
        if (!id) return;

        const text = extractTocLabel(node).trim();
        if (!text) return;

        items.push({ depth, id, text });
      });

      if (items.length > 0) {
        ctx.widgets["toc"] = { minDepth, maxDepth, items };
      }
    },
  };
}
