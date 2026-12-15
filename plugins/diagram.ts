import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";
import { rawFigure, registerFigure } from "./figure.js";

import { escapeHtml, extractText } from "../core/parser.js";
import type { DocContext, DocPlugin } from "../core/types.js";

const MARKC_REF_ATTR_RE = /data-markc-ref="([^"]+)"/g;

/**
 * Interactive SVG Diagram plugin (`::diagram[assets/arch.svg]{title="..."}`).
 *
 * - Pass 1 (`collect`): reads the `.svg` file (guarded against path traversal).
 * - Pass 2 (`resolve`): statically checks every `data-markc-ref="..."` inside the SVG
 *   against `SymbolTable` and resolves them to canonical `docId#localId` IDs.
 * - Web (`transformWeb`): inlines the `<svg>` so CSS variables adapt to light/dark themes
 *   and `bus.js` binds click-to-jump / hover automatically.
 * - Raw (`transformRaw`): cleanly degrades to `![title](src)`.
 */
export function diagramPlugin(): DocPlugin {
  return {
    name: "diagram",
    handles: { leaf: ["diagram"] },

    async collect(ctx: DocContext, ast: any) {
      const nodes: any[] = [];
      visit(ast, "leafDirective", (node: any) => {
        if (node.name === "diagram") nodes.push(node);
      });

      const absRoot = path.resolve(ctx.config.rootDir);

      for (const node of nodes) {
        const attrs = node.attributes ?? {};
        const src: string = (attrs.src ?? extractText(node)).trim();
        const line = node.position?.start?.line;

        if (!src) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "diagram",
            message: `::diagram is missing required SVG path`,
            line,
          });
          continue;
        }

        const absPath = path.resolve(absRoot, src);
        const rel = path.relative(absRoot, absPath);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "diagram",
            message: `Diagram path "${src}" escapes project root`,
            line,
          });
          continue;
        }

        ctx.watchFile?.(absPath);
        let svgContent: string;
        try {
          svgContent = await fs.readFile(absPath, "utf8");
        } catch {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "diagram",
            message: `Diagram SVG not found: "${src}"`,
            line,
          });
          continue;
        }

        const diagramId: string = (attrs.id ?? "").trim();
        const title: string = (attrs.title ?? "").trim();
        registerFigure(ctx, { id: diagramId, title, src, figureType: "diagram" }, line);

        node.data = {
          ...node.data,
          diagramId,
          diagramSrc: src,
          diagramTitle: title,
          diagramSvg: svgContent.trim(),
        };
      }
    },

    resolve(ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any) => {
        if (node.name !== "diagram" || !node.data?.diagramSvg) return;

        const svg: string = node.data.diagramSvg;
        const line = node.position?.start?.line;
        const resolvedSvg = svg.replace(MARKC_REF_ATTR_RE, (full, rawRef: string) => {
          const entry = ctx.symbols.resolve(rawRef, ctx.docId);
          if (!entry) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "diagram",
              message: `Unresolved data-markc-ref="${rawRef}" inside diagram "${node.data.diagramSrc}"`,
              line,
            });
            return full;
          }
          ctx.referencedSymbols.add(entry.id);
          return `data-markc-ref="${escapeHtml(entry.id)}"`;
        });

        node.data.diagramSvg = resolvedSvg;
      });
    },

    transformWeb(_ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any, index, parent) => {
        if (
          node.name !== "diagram" ||
          !parent ||
          typeof index !== "number" ||
          !node.data?.diagramSvg
        ) {
          return;
        }

        const idAttr = node.data.diagramId
          ? ` id="${escapeHtml(node.data.diagramId)}"`
          : "";
        const title: string = node.data.diagramTitle ?? "";
        const caption = title
          ? `<figcaption>${escapeHtml(title)}</figcaption>`
          : "";

        parent.children[index] = {
          type: "html",
          value: `<figure class="markc-widget markc-diagram-fig"${idAttr}><div class="markc-diagram-wrap">${node.data.diagramSvg}</div>${caption}</figure>`,
        };
      });
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any, index, parent) => {
        if (
          node.name !== "diagram" ||
          !parent ||
          typeof index !== "number" ||
          !node.data?.diagramSrc
        ) {
          return;
        }

        const nodes = rawFigure(node.data.diagramId, node.data.diagramSrc, node.data.diagramTitle);
        parent.children.splice(index, 1, ...nodes);
        return index + nodes.length;
      });
    },
  };
}
