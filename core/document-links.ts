import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";

import { escapeHtml } from "./parser.js";
import { configuredAssetPath, resolveAssetUrl } from "./static-assets.js";
import type { DocContext, SymbolEntry } from "./types.js";

const LINE_RANGE_RE = /^(.+):L(\d+)-L?(\d+)$/;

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

export function resolveSymbol(ctx: DocContext, target: string, line?: number) {
  return ctx.symbols.resolve(target, ctx.docId) ?? resolveLineRange(ctx, target, line);
}

function documentUrls(ctx: DocContext, docId: string, query: string, webHash: string, rawHash = webHash) {
  const local = ctx.docId === docId && !!webHash;
  const html = (local ? "" : `${docId}.html`) + query + webHash;
  if (ctx.config.baseUrl && docId !== ctx.docId) {
    const base = ctx.config.baseUrl.replace(/\/$/, "");
    return { html, md: `${base}/${html}` };
  }
  return { html, md: (local ? "" : `${docId}.md`) + query + rawHash };
}

/** Synthetic line ranges and regions point at their first real HTML line and the Raw block. */
export function symbolUrls(ctx: DocContext, entry: SymbolEntry, query = "") {
  const hash = entry.url.indexOf("#");
  const webHash = hash < 0 ? "#" + entry.localId : entry.url.slice(hash);
  const rawHash = "#" + String(entry.meta?.rawAnchor ?? entry.localId);
  return documentUrls(ctx, entry.docId, query, webHash, rawHash);
}

/** Resolve source-relative paths before either backend flattens chapters to document IDs. */
export async function resolveDocumentLinks(
  ctx: DocContext,
  ast: any,
  documents: Map<string, string>,
  checkFragment: (targetDoc: string, id: string, line?: number) => void,
): Promise<void> {
  const nodes: any[] = [];
  const imageRefs = new Set<string>();
  visit(ast, "imageReference", (node: any) => { imageRefs.add(node.identifier); });
  visit(ast, ["link", "definition", "image"], (node: any) => { nodes.push(node); });
  for (const node of nodes) {
    const url: string = node.url;
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(url)) continue;
    const [, pathname, query = "", fragment = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url)!;
    if (!pathname && !fragment.slice(1)) continue;

    const line = node.position?.start?.line;
    let source: string;
    let id: string;
    try {
      source = decodeURIComponent(pathname);
      id = decodeURIComponent(fragment.slice(1));
    } catch {
      ctx.reportError({ docId: ctx.docId, plugin: "link", message: `Invalid URL "${url}"`, line });
      continue;
    }

    let sourcePath = source ? path.resolve(path.dirname(ctx.filePath), source) : ctx.filePath;
    const docId = documents.get(sourcePath);
    if (docId) {
      const symbol = id ? resolveSymbol(ctx, `${docId}#${id}`, line) : undefined;
      if (id && !symbol) checkFragment(docId, id, line);
      const documentLink = symbol
        ? symbolUrls(ctx, symbol, query)
        : documentUrls(ctx, docId, query, fragment);
      node.data = { ...node.data, documentLink };
      continue;
    }

    // Older books also use output-relative links such as assets/a.svg from nested chapters.
    const rootPath = path.resolve(ctx.config.rootDir, source);
    if (rootPath !== sourcePath && configuredAssetPath(ctx.config, rootPath) &&
        !(await fs.stat(sourcePath).catch(() => null))) {
      sourcePath = rootPath;
    }
    const image = node.type === "image" || imageRefs.has(node.identifier);
    if (image || configuredAssetPath(ctx.config, sourcePath)) {
      const dest = await resolveAssetUrl(ctx, sourcePath, {
        docId: ctx.docId, plugin: "link", line, message: `Asset not found: "${pathname}"`,
      });
      if (dest) node.url = dest + query + fragment;
    } else if (sourcePath.toLowerCase().endsWith(".md")) {
      ctx.reportError({ docId: ctx.docId, plugin: "link", message: `Unknown chapter "${pathname}"`, line });
    }
  }
}

export function emitDocumentLinks(ast: any, format: "html" | "md"): void {
  visit(ast, ["link", "definition"], (node: any) => {
    const link = node.data?.documentLink;
    if (link) node.url = link[format];
  });
}
