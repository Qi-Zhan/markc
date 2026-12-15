import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";
import { rawFigure, registerFigure } from "./figure.js";

import { escapeHtml, extractText } from "../core/parser.js";
import type { DocContext, DocPlugin } from "../core/types.js";

const RESERVED_ATTRS = new Set([
  "fallback",
  "title",
  "alt",
  "id",
  "target",
  "markc-widget",
  "doc-id",
]);
const SAFE_ATTR_KEY_RE = /^[a-zA-Z0-9_-]+$/;

/**
 * General interactive widget plugin (`::widget[assets/my-widget.js]{fallback="assets/my-widget.svg" target="..." ...}`).
 *
 * - Compile time: verifies script, fallback asset, and optional `target` symbol exist;
 *   registers the script path as Web-only so Raw Markdown exports never include JS.
 * - Web backend: mounts a `<figure data-markc-widget="...">` container and schedules
 *   `<script type="module" src="...">` on the page (no caption unless `title` is given).
 * - Raw Markdown backend: downgrades cleanly to `![alt](fallback)`.
 */
export function widgetPlugin(): DocPlugin {
  return {
    name: "widget",
    handles: { leaf: ["widget"] },

    async collect(ctx: DocContext, ast: any) {
      const nodes: any[] = [];
      visit(ast, "leafDirective", (node: any) => {
        if (node.name === "widget") nodes.push(node);
      });

      const scripts = new Set<string>(
        Array.isArray(ctx.widgets["widgetScripts"])
          ? (ctx.widgets["widgetScripts"] as string[])
          : [],
      );

      for (const node of nodes) {
        const line = node.position?.start?.line;
        const rawSrc = extractText(node).trim();
        const attrs: Record<string, string> = node.attributes ?? {};

        if (!rawSrc) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "widget",
            message:
              'Missing widget script path (expected ::widget[assets/xxx.js]{fallback="..."})',
            line,
          });
          continue;
        }

        const src = rawSrc.replace(/^\.\//, "");
        const absSrc = path.resolve(ctx.config.rootDir, src);
        ctx.watchFile?.(absSrc);
        try {
          await fs.access(absSrc);
        } catch {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "widget",
            message: `Widget script not found: "${src}"`,
            line,
          });
          continue;
        }

        const fallback = attrs.fallback?.replace(/^\.\//, "");
        if (fallback) {
          const absFallback = path.resolve(ctx.config.rootDir, fallback);
          ctx.watchFile?.(absFallback);
          try {
            await fs.access(absFallback);
          } catch {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "widget",
              message: `Widget fallback asset not found: "${fallback}"`,
              line,
            });
          }
        }

        ctx.webOnlyAssets.add(absSrc);
        scripts.add(src);

        const extraAttrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(attrs)) {
          if (
            !RESERVED_ATTRS.has(k) &&
            SAFE_ATTR_KEY_RE.test(k) &&
            typeof v === "string"
          ) {
            extraAttrs[k] = v;
          }
        }

        const widgetId = (attrs.id ?? "").trim();
        const widgetTitle = (attrs.title ?? "").trim();
        const widgetAlt = (attrs.alt ?? widgetTitle).trim();

        registerFigure(ctx, {
          id: widgetId, title: widgetTitle, alt: widgetAlt, src, fallback, figureType: "widget",
        }, line);

        node.data = {
          ...node.data,
          widgetSrc: src,
          widgetFallback: fallback ?? "",
          widgetTarget: attrs.target?.trim() ?? "",
          widgetTitle,
          widgetAlt,
          widgetId,
          widgetAttrs: extraAttrs,
        };
      }

      if (scripts.size > 0) {
        ctx.widgets["widgetScripts"] = [...scripts];
      }
    },

    resolve(ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any) => {
        if (node.name !== "widget" || !node.data?.widgetTarget) return;
        const rawTarget: string = node.data.widgetTarget;
        const line = node.position?.start?.line;
        const entry = ctx.symbols.resolve(rawTarget, ctx.docId);
        if (!entry) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "widget",
            message: `Unresolved widget target="${rawTarget}"`,
            line,
          });
          return;
        }
        ctx.referencedSymbols.add(entry.id);
        node.data.resolvedTarget = entry.id;
      });
    },

    transformWeb(_ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any, index, parent) => {
        if (
          node.name !== "widget" ||
          !parent ||
          typeof index !== "number" ||
          !node.data?.widgetSrc
        ) {
          return;
        }

        const idAttr = node.data.widgetId
          ? ` id="${escapeHtml(node.data.widgetId)}"`
          : "";
        const targetAttr = node.data.resolvedTarget
          ? ` data-target="${escapeHtml(node.data.resolvedTarget)}"`
          : "";
        const dataAttrs = Object.entries(
          (node.data.widgetAttrs ?? {}) as Record<string, string>,
        )
          .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v)}"`)
          .join("");
        const title: string = node.data.widgetTitle ?? "";
        const caption = title
          ? `<figcaption>${escapeHtml(title)}</figcaption>`
          : "";

        parent.children[index] = {
          type: "html",
          value: `<figure class="markc-widget markc-diagram-fig markc-interactive-widget"${idAttr} data-markc-widget="${escapeHtml(node.data.widgetSrc)}"${targetAttr}${dataAttrs}><div class="markc-widget-mount"></div>${caption}</figure>`,
        };
      });
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any, index, parent) => {
        if (
          node.name !== "widget" ||
          !parent ||
          typeof index !== "number" ||
          !node.data?.widgetSrc
        ) {
          return;
        }

        const nodes = rawFigure(node.data.widgetId, node.data.widgetFallback, node.data.widgetAlt || node.data.widgetTitle);
        parent.children.splice(index, 1, ...nodes);
        return index + nodes.length;
      });
    },
  };
}
