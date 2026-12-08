import { visit } from "unist-util-visit";

import { escapeHtml, extractText } from "../core/parser.js";
import type { DocContext, DocPlugin, SymbolEntry } from "../core/types.js";

const LINE_RANGE_RE = /^(.+):L(\d+)-L?(\d+)$/;

function parseRefTarget(node: any): { target: string; customLabel?: string } {
  const attrTarget = node.attributes?.to;
  const innerText = extractText(node).trim();

  if (typeof attrTarget === "string" && attrTarget.trim().length > 0) {
    return { target: attrTarget.trim(), customLabel: innerText || undefined };
  }
  return { target: innerText };
}

/**
 * Resolves ad-hoc line range references like `code-id:L8-L10` or `fa2-fwd:L10-L14`
 * from already-registered single-line symbols, registering a synthetic range symbol once.
 */
function resolveLineRange(
  ctx: DocContext,
  target: string,
  line?: number,
): SymbolEntry | undefined {
  const match = target.match(LINE_RANGE_RE);
  if (!match) return undefined;

  const [, baseRef, startStr, endStr] = match;
  const start = Number.parseInt(startStr!, 10);
  const end = Number.parseInt(endStr!, 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
    return undefined;
  }

  const firstEntry = ctx.symbols.resolve(`${baseRef}:L${start}`, ctx.docId);
  if (!firstEntry) return undefined;

  const lineOwner = firstEntry.meta?.lineOwner;
  if (typeof lineOwner !== "string") return undefined;

  const entries: SymbolEntry[] = [];
  const lineNums: number[] = [];
  for (let ln = start; ln <= end; ln++) {
    const e = ctx.symbols.get(`${firstEntry.docId}#${lineOwner}:L${ln}`);
    if (!e) return undefined;
    entries.push(e);
    lineNums.push(ln);
  }

  const rangeLocalId = `${lineOwner}:L${start}-L${end}`;
  const fullId = `${firstEntry.docId}#${rangeLocalId}`;
  const existing = ctx.symbols.get(fullId);
  if (existing) return existing;

  const parentEntry = ctx.symbols.get(`${firstEntry.docId}#${lineOwner}`);
  const headerLabel = parentEntry?.summary ?? parentEntry?.title ?? lineOwner;
  const rangeLabel = start === end ? `L${start}` : `L${start}-L${end}`;

  const bodyHtml =
    firstEntry.kind === "code"
      ? `<pre class="markc-card-code"><code>${escapeHtml(entries.map((e) => e.summary ?? "").join("\n"))}</code></pre>`
      : entries
          .map((e) => {
            const m = e.previewHtml.match(/<div class="markc-card-alg-line">[\s\S]*?<\/div>/);
            return m ? m[0] : `<div class="markc-card-alg-line">${escapeHtml(e.summary ?? "")}</div>`;
          })
          .join("");

  const synthetic: SymbolEntry = {
    id: fullId,
    docId: firstEntry.docId,
    localId: rangeLocalId,
    kind: firstEntry.kind,
    title: `${parentEntry?.title ?? lineOwner} · ${rangeLabel}`,
    summary: `${headerLabel} (${rangeLabel})`,
    previewHtml: [
      `<div class="markc-card-kicker">${escapeHtml(headerLabel)} · ${rangeLabel}</div>`,
      bodyHtml,
    ].join(""),
    url: `${firstEntry.docId}.html#${lineOwner}:L${start}`,
    meta: {
      rawAnchor: lineOwner,
      lineOwner,
      lines: lineNums,
    },
  };
  ctx.symbols.register(synthetic, line);
  return synthetic;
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
        const entry =
          ctx.symbols.resolve(target, ctx.docId) ??
          resolveLineRange(ctx, target, node.position?.start?.line);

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
        const webAnchor =
          typeof entry.meta?.lineOwner === "string" &&
          Array.isArray(entry.meta?.lines) &&
          entry.meta.lines.length > 0
            ? `${entry.meta.lineOwner}:L${entry.meta.lines[0]}`
            : entry.localId;
        let href = entry.url;
        if (entry.docId === ctx.docId) {
          href = `#${webAnchor}`;
        } else if (entry.docId !== "bib") {
          href = `${entry.docId}.html#${webAnchor}`;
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

        const rawHash = "#" + String(entry.meta?.rawAnchor ?? entry.localId);

        if (entry.docId === ctx.docId) {
          parent.children[index] = {
            type: "link",
            url: rawHash,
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
