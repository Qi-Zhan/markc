import { visit } from "unist-util-visit";

import {
  escapeHtml,
  extractText,
  renderInlineMathHtml,
} from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext, DocPlugin } from "../core/types.js";

export interface AlgLine {
  lineNo: number;
  indent: number;
  rawText: string;
  /** Optional target heading/section to jump to on click (from trailing `-> target`). */
  linkTarget?: string;
  resolvedLinkId?: string;
}

export interface ParsedAlgorithm {
  id: string;
  title: string;
  caption?: string;
  lines: AlgLine[];
}

const LEADING_KW_RE =
  /^(Input:|Output:|end for\b|end if\b|for\b|if\b|else\b|return\b|Load\b|Write\b|Compute\b|Initialize\b|Save\b)/;
const TRAILING_KW_RE = /(\bdo|\bthen)$/;

/** Renders inline `$...$` math via KaTeX (respecting `\$`) and bolds statement keywords. */
function renderAlgLineHtml(text: string): string {
  return renderInlineMathHtml(text, (escaped, idx, total) => {
    let html = escaped;
    if (idx === 0) {
      html = html.replace(LEADING_KW_RE, '<span class="markc-alg-kw">$1</span>');
    }
    if (idx === total - 1) {
      html = html.replace(TRAILING_KW_RE, '<span class="markc-alg-kw">$1</span>');
    }
    return html;
  });
}

/**
 * Parses lines inside `:::algorithm{id="fa2-fwd" title="..."}`.
 * Supports optional trailing `-> target` to jump to a section in the article.
 */
function parseAlgorithmBody(rawBody: string): AlgLine[] {
  const rawLines = rawBody.split(/\r?\n/);
  const lines: AlgLine[] = [];
  let lineNo = 0;

  for (const raw of rawLines) {
    if (raw.trim().length === 0) continue;
    lineNo++;

    const leadingSpaces = raw.match(/^(\s*)/)?.[1].length ?? 0;
    const indent = Math.floor(leadingSpaces / 2);
    let content = raw.trim();

    let linkTarget: string | undefined;
    const linkMatch = content.match(/\s+->\s+([A-Za-z0-9_#:-]+)\s*$/);
    if (linkMatch) {
      linkTarget = linkMatch[1].trim();
      content = content.slice(0, linkMatch.index).trimEnd();
    }

    lines.push({
      lineNo,
      indent,
      rawText: content,
      linkTarget,
    });
  }

  return lines;
}

/**
 * Standalone LaTeX-style interactive Algorithm plugin (`:::algorithm{...}`).
 *
 * - Every line registers as a Symbol (`docId#algId:L<k>`) so prose can write
 *   `:ref[第 11 行]{to="fa2-fwd:L11"}` and hover to preview that exact line.
 * - Lines ending with `-> section-id` preview and jump to the matching prose section.
 */
export function algorithmPlugin(): DocPlugin {
  return {
    name: "algorithm",
    handles: { container: ["algorithm"] },

    collect(ctx: DocContext, ast: any) {
      let unnamedCounter = 0;

      visit(ast, "containerDirective", (node: any) => {
        if (node.name !== "algorithm") return;

        const attrs = node.attributes ?? {};
        const id: string = attrs.id ?? `alg-${unnamedCounter++}`;
        const title: string = attrs.title ?? "Algorithm";
        const caption: string | undefined = attrs.caption;

        let rawBody = "";
        if (node.children?.length === 1 && node.children[0].type === "code") {
          rawBody = node.children[0].value ?? "";
        } else {
          rawBody = (node.children ?? []).map(extractText).join("\n");
        }

        const lines = parseAlgorithmBody(rawBody);
        const parsed: ParsedAlgorithm = { id, title, caption, lines };
        node.data = { ...node.data, algorithm: parsed };

        ctx.symbols.register(
          {
            id: `${ctx.docId}#${id}`,
            docId: ctx.docId,
            localId: id,
            kind: "custom",
            title,
            summary: caption ?? `${title} (${lines.length} lines)`,
            previewHtml: [
              `<div class="markc-card-title">${escapeHtml(title)}</div>`,
              caption ? `<p class="markc-card-body">${escapeHtml(caption)}</p>` : "",
            ].join(""),
            url: `${ctx.docId}.html#${id}`,
          },
          node.position?.start?.line,
        );

        for (const line of lines) {
          const localLineId = `${id}:L${line.lineNo}`;
          const lineHtml = renderAlgLineHtml(line.rawText);
          ctx.symbols.register(
            {
              id: `${ctx.docId}#${localLineId}`,
              docId: ctx.docId,
              localId: localLineId,
              kind: "custom",
              title: `${title} · Line ${line.lineNo}`,
              meta: { rawAnchor: id, lineOwner: id, lines: [line.lineNo] },
              summary: line.rawText,
              previewHtml: [
                `<div class="markc-card-kicker">${escapeHtml(title)} · Line ${line.lineNo}</div>`,
                `<div class="markc-card-alg-line">${lineHtml}</div>`,
              ].join(""),
              url: `${ctx.docId}.html#${localLineId}`,
            },
            node.position?.start?.line,
          );
        }
      });
    },

    resolve(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any) => {
        if (node.name !== "algorithm") return;
        const parsed: ParsedAlgorithm | undefined = node.data?.algorithm;
        if (!parsed) return;

        for (const line of parsed.lines) {
          if (!line.linkTarget) continue;
          const sym = ctx.symbols.resolve(line.linkTarget, ctx.docId);
          if (!sym) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "algorithm",
              message: `Algorithm "${parsed.id}" line ${line.lineNo} links to unknown symbol "${line.linkTarget}"`,
              line: node.position?.start?.line,
            });
          } else {
            line.resolvedLinkId = sym.id;
            ctx.referencedSymbols.add(sym.id);
          }
        }
      });
    },

    transformWeb(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any, index, parent) => {
        if (node.name !== "algorithm" || !parent || typeof index !== "number") {
          return;
        }
        const parsed: ParsedAlgorithm | undefined = node.data?.algorithm;
        if (!parsed) return;

        const linesHtml = parsed.lines
          .map((line) => {
            const localLineId = `${parsed.id}:L${line.lineNo}`;
            const fullLineId = `${ctx.docId}#${localLineId}`;
            const indentPx = line.indent * 18;
            const classes = ["markc-alg-line"];
            if (line.resolvedLinkId) classes.push("is-linked");

            const attrs = [
              `id="${escapeHtml(localLineId)}"`,
              `class="${classes.join(" ")}"`,
              `data-markc-symbol="${escapeHtml(fullLineId)}"`,
            ];
            if (line.resolvedLinkId) {
              attrs.push(`data-markc-ref="${escapeHtml(line.resolvedLinkId)}"`);
            }

            const badge = line.resolvedLinkId
              ? '<span class="markc-alg-badge">↗</span>'
              : "";

            return `<div ${attrs.join(" ")}><span class="markc-alg-ln">${line.lineNo}</span><span class="markc-alg-text" style="padding-left:${indentPx}px">${renderAlgLineHtml(line.rawText)}</span>${badge}</div>`;
          })
          .join("\n");

        const captionHtml = parsed.caption
          ? `<figcaption class="markc-alg-caption">${escapeHtml(parsed.caption)}</figcaption>`
          : "";

        parent.children[index] = {
          type: "html",
          value: [
            `<figure class="markc-algorithm" id="${escapeHtml(parsed.id)}" data-markc-symbol="${escapeHtml(`${ctx.docId}#${parsed.id}`)}">`,
            `  <div class="markc-alg-header">${escapeHtml(parsed.title)}</div>`,
            `  <div class="markc-alg-body">${linesHtml}</div>`,
            `  ${captionHtml}`,
            `</figure>`,
          ].join("\n"),
        };
      });
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any, index, parent) => {
        if (node.name !== "algorithm" || !parent || typeof index !== "number") {
          return;
        }
        const parsed: ParsedAlgorithm | undefined = node.data?.algorithm;
        if (!parsed) return;

        const textLines = parsed.lines.map((l) => {
          const num = String(l.lineNo).padStart(2, " ");
          const pad = "  ".repeat(l.indent);
          return `${num}: ${pad}${l.rawText}`;
        });

        parent.children.splice(index, 1, rawAnchor(parsed.id), {
          type: "code",
          lang: "text",
          value: `${parsed.title}\n${"-".repeat(48)}\n${textLines.join("\n")}`,
        });
        return index + 2;
      });
    },
  };
}
