import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";

import { escapeHtml, extractText } from "../core/parser.js";
import type { DocContext, DocPlugin, ProjectContext } from "../core/types.js";

export interface BibEntry {
  key: string;
  entryType: string;
  title: string;
  author: string;
  year: string;
  venue: string;
  url?: string;
}

const BIB_STORE_KEY = "markc:bib-entries";

function isSafeUrl(url: string | undefined): url is string {
  if (!url) return false;
  return /^(https?:\/\/|#)/i.test(url.trim());
}

/** Derives a neutral, truthful link label (e.g. `arxiv.org ↗`, `docs.nvidia.com ↗`). */
function formatLinkLabel(url: string): string {
  try {
    return `${new URL(url).hostname.replace(/^www\./i, "")} ↗`;
  } catch {
    return "Open ↗";
  }
}

/**
 * Clean BibTeX parser handling escaped braces/quotes (`\{`, `\}`, `\"`),
 * skipping over entry bodies properly, and decoding common LaTeX accents.
 */
export function parseBibtex(source: string): Map<string, BibEntry> {
  const entries = new Map<string, BibEntry>();
  const headerRe = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g;

  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(source)) !== null) {
    const entryType = match[1].toLowerCase();
    const key = match[2].trim();

    let pos = headerRe.lastIndex;
    let depth = 1;
    let inQuotes = false;
    while (pos < source.length && depth > 0) {
      const ch = source[pos];
      if (ch === "\\" && pos + 1 < source.length) {
        pos += 2;
        continue;
      }
      if (ch === '"' && depth === 1) {
        inQuotes = !inQuotes;
      } else if (!inQuotes) {
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
      }
      pos++;
    }

    const body = source.slice(headerRe.lastIndex, pos - 1);
    headerRe.lastIndex = pos;

    const fields = parseBibFields(body);
    const safeUrl = isSafeUrl(fields.url) ? fields.url : undefined;

    entries.set(key, {
      key,
      entryType,
      title: fields.title ?? key,
      author: fields.author ?? "Unknown",
      year: fields.year ?? "",
      venue: fields.booktitle ?? fields.journal ?? fields.publisher ?? "",
      url: safeUrl,
    });
  }

  return entries;
}

function cleanBibValue(raw: string): string {
  return raw
    .replace(/\\'\{?e\}?/g, "é")
    .replace(/\\'\{?a\}?/g, "á")
    .replace(/\\"\{?o\}?/g, "ö")
    .replace(/\\"\{?u\}?/g, "ü")
    .replace(/\\"\{?a\}?/g, "ä")
    .replace(/\{\\L\}|\\L\b/g, "Ł")
    .replace(/\s+/g, " ")
    .replace(/[{}]/g, "")
    .trim();
}

function parseBibFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let i = 0;

  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i])) i++;
    if (i >= body.length) break;

    const nameStart = i;
    while (i < body.length && /[A-Za-z0-9_-]/.test(body[i])) i++;
    const fieldName = body.slice(nameStart, i).toLowerCase();

    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] !== "=") break;
    i++;
    while (i < body.length && /\s/.test(body[i])) i++;

    let value = "";
    if (body[i] === "{") {
      i++;
      let depth = 1;
      const start = i;
      while (i < body.length && depth > 0) {
        if (body[i] === "\\" && i + 1 < body.length) {
          i += 2;
          continue;
        }
        if (body[i] === "{") depth++;
        else if (body[i] === "}") depth--;
        i++;
      }
      value = body.slice(start, i - 1);
    } else if (body[i] === '"') {
      i++;
      const start = i;
      while (i < body.length && body[i] !== '"') {
        if (body[i] === "\\" && i + 1 < body.length) {
          i += 2;
          continue;
        }
        i++;
      }
      value = body.slice(start, i);
      if (body[i] === '"') i++;
    } else {
      const start = i;
      while (i < body.length && body[i] !== "," && body[i] !== "\n") i++;
      value = body.slice(start, i);
    }

    if (fieldName) {
      fields[fieldName] = cleanBibValue(value);
    }
  }
  return fields;
}

/**
 * Bibliography plugin (`:cite[key]` or `:cite[key1, key2]`).
 */
function resolveBibHeading(ctx: DocContext): string {
  const lang = ctx.config.site?.lang?.toLowerCase() ?? "en";
  return lang.startsWith("zh") ? "参考文献" : "References";
}

export function bibPlugin(): DocPlugin {
  return {
    name: "bib",
    handles: { text: ["cite"] },

    async init(ctx: ProjectContext) {
      if (!ctx.config.bib) return;

      const bibPath = path.resolve(ctx.config.rootDir, ctx.config.bib);
      const raw = await fs.readFile(bibPath, "utf8");
      const entries = parseBibtex(raw);
      ctx.store.set(BIB_STORE_KEY, entries);

      for (const entry of entries.values()) {
        const metaLine = [entry.author, entry.venue, entry.year]
          .filter(Boolean)
          .join(" · ");
        const previewHtml = [
          `<div class="markc-card-title">${escapeHtml(entry.title)}</div>`,
          `<div class="markc-card-meta">${escapeHtml(metaLine)}</div>`,
          entry.url
            ? `<a class="markc-card-link" href="${escapeHtml(entry.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(formatLinkLabel(entry.url))}</a>`
            : "",
        ].join("");

        ctx.symbols.register({
          id: `bib#${entry.key}`,
          docId: "bib",
          localId: entry.key,
          kind: "bib",
          title: entry.title,
          summary: metaLine,
          previewHtml,
          url: entry.url ?? `#bib-${entry.key}`,
          meta: { ...entry },
        });
      }
    },

    resolve(ctx: DocContext, ast: any) {
      visit(ast, "textDirective", (node: any) => {
        if (node.name !== "cite") return;

        const keys = extractText(node)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

        if (keys.length === 0) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "bib",
            message: `Empty citation ":cite[]"`,
            line: node.position?.start?.line,
          });
          return;
        }

        const validKeys: string[] = [];
        for (const key of keys) {
          const sym = ctx.symbols.get(`bib#${key}`);
          if (!sym) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "bib",
              message: `Unknown citation key ":cite[${key}]"`,
              line: node.position?.start?.line,
            });
            continue;
          }
          ctx.referencedSymbols.add(sym.id);
          if (!ctx.citedBibKeys.includes(key)) {
            ctx.citedBibKeys.push(key);
          }
          validKeys.push(key);
        }

        node.data = { ...node.data, citedKeys: validKeys };
      });
    },

    transformWeb(ctx: DocContext, ast: any) {
      const bibMap = ctx.store.get(BIB_STORE_KEY) as
        | Map<string, BibEntry>
        | undefined;

      visit(ast, "textDirective", (node: any, index, parent) => {
        if (node.name !== "cite" || !parent || typeof index !== "number") return;
        const keys: string[] = node.data?.citedKeys ?? [];
        if (keys.length === 0) return;

        const html = keys
          .map((key) => {
            const num = ctx.citedBibKeys.indexOf(key) + 1;
            return `<a class="markc-cite" href="#bib-${escapeHtml(key)}" data-markc-ref="bib#${escapeHtml(key)}">[${num}]</a>`;
          })
          .join("");

        parent.children[index] = { type: "html", value: html };
      });

      if (ctx.citedBibKeys.length > 0 && bibMap) {
        const itemsHtml = ctx.citedBibKeys
          .map((key, idx) => {
            const e = bibMap.get(key);
            if (!e) return "";
            const titlePart = e.url
              ? `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.title)}</a>`
              : escapeHtml(e.title);
            const meta = [e.author, e.venue, e.year].filter(Boolean).join(". ");
            return `<li id="bib-${escapeHtml(key)}" data-markc-symbol="bib#${escapeHtml(key)}"><span class="markc-ref-num">[${idx + 1}]</span> <strong>${titlePart}</strong>. ${escapeHtml(meta)}.</li>`;
          })
          .join("\n");

        const heading = resolveBibHeading(ctx);
        const openAttr = ctx.layout === "slides" ? " open" : "";
        ast.children.push({
          type: "html",
          data: { markcRole: "references", title: heading },
          value: `<section class="markc-references"><details class="markc-references-fold"${openAttr}><summary class="markc-references-summary"><span class="markc-fold-caret" aria-hidden="true"></span><span class="markc-references-title">${escapeHtml(heading)}</span><span class="markc-references-count">${ctx.citedBibKeys.length}</span></summary><ol>${itemsHtml}</ol></details></section>`,
        });
      }
    },

    transformRaw(ctx: DocContext, ast: any) {
      const bibMap = ctx.store.get(BIB_STORE_KEY) as
        | Map<string, BibEntry>
        | undefined;

      visit(ast, "textDirective", (node: any, index, parent) => {
        if (node.name !== "cite" || !parent || typeof index !== "number") return;
        const keys: string[] = node.data?.citedKeys ?? [];
        if (keys.length === 0) return;

        const text = keys
          .map((key) => `[${ctx.citedBibKeys.indexOf(key) + 1}]`)
          .join("");
        parent.children[index] = { type: "html", value: text };
      });

      if (ctx.citedBibKeys.length > 0 && bibMap) {
        const heading = resolveBibHeading(ctx);
        ast.children.push({
          type: "heading",
          depth: 2,
          children: [{ type: "text", value: heading }],
        });

        const listItems = ctx.citedBibKeys.map((key, idx) => {
          const e = bibMap.get(key);
          const meta = e
            ? [e.author, e.venue, e.year].filter(Boolean).join(", ")
            : "";
          const children: any[] = [{ type: "html", value: `[${idx + 1}] ` }];
          if (e?.url) {
            children.push({
              type: "link",
              url: e.url,
              children: [{ type: "text", value: e.title }],
            });
          } else {
            children.push({ type: "text", value: e?.title ?? key });
          }
          if (meta) {
            children.push({ type: "text", value: ` — ${meta}` });
          }
          return {
            type: "listItem",
            children: [{ type: "paragraph", children }],
          };
        });

        ast.children.push({
          type: "list",
          ordered: false,
          children: listItems,
        });
      }
    },
  };
}
