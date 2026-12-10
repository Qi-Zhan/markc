import { visit } from "unist-util-visit";

import {
  escapeHtml,
  renderMathHtml,
  splitInlineMath,
} from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext, DocPlugin } from "../core/types.js";

export type AlgorithmRawFormat = "aligned" | "table";

export interface AlgorithmPluginOptions {
  /** Raw Markdown export format (`"aligned"` by default for widest math portability). */
  rawFormat?: AlgorithmRawFormat;
}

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

type AlgToken =
  | { kind: "keyword"; value: string }
  | { kind: "text"; value: string }
  | { kind: "math"; value: string };

/** Splits an algorithm line into unified `keyword | text | math` tokens shared by all renderers. */
function tokenizeAlgorithmLine(rawText: string): AlgToken[] {
  const tokens: AlgToken[] = [];
  const segments = splitInlineMath(rawText);
  const total = segments.length;

  segments.forEach((seg, idx) => {
    if (seg.isMath) {
      tokens.push({ kind: "math", value: seg.value });
      return;
    }

    let rest = seg.value;
    if (idx === 0) {
      const m = rest.match(LEADING_KW_RE);
      if (m) {
        tokens.push({ kind: "keyword", value: m[1] });
        rest = rest.slice(m[1].length);
      }
    }

    if (idx === total - 1 && rest.length > 0) {
      const m = rest.match(TRAILING_KW_RE);
      if (m && typeof m.index === "number") {
        const prefix = rest.slice(0, m.index);
        if (prefix) tokens.push({ kind: "text", value: prefix });
        tokens.push({ kind: "keyword", value: m[1] });
        return;
      }
    }

    if (rest) {
      tokens.push({ kind: "text", value: rest });
    }
  });

  return tokens;
}

/** Renders inline `$...$` math via KaTeX (respecting `\$`) and bolds statement keywords. */
function renderAlgLineHtml(text: string): string {
  return tokenizeAlgorithmLine(text)
    .map((tok) => {
      switch (tok.kind) {
        case "keyword":
          return `<span class="markc-alg-kw">${escapeHtml(tok.value)}</span>`;
        case "math":
          return renderMathHtml(tok.value);
        case "text":
          return escapeHtml(tok.value);
      }
    })
    .join("");
}

/** Escapes plain text for safe inclusion inside LaTeX `\text{...}`. */
function escapeLatexText(text: string): string {
  return text.replace(/[\\{}$%#&_~^]/g, (ch) => {
    switch (ch) {
      case "\\":
        return "\\textbackslash ";
      case "^":
        return "\\^{}";
      case "~":
        return "\\~{}";
      default:
        return `\\${ch}`;
    }
  });
}

/** Formats a plain-text slice inside a LaTeX `aligned` row, keeping boundary spaces cleanly. */
function formatLatexTextSlice(text: string): string {
  if (!text) return "";
  if (/^\s+$/.test(text)) return "\\ ";
  return `\\text{${escapeLatexText(text)}}`;
}

/** Converts an algorithm line into a LaTeX `aligned` row: `1.\quad & ...`. */
function renderAlgLineLatex(line: AlgLine): string {
  const parts: string[] = [];
  if (line.indent > 0) {
    parts.push("\\quad".repeat(line.indent) + " ");
  }

  let prevKind: AlgToken["kind"] | undefined;
  for (const tok of tokenizeAlgorithmLine(line.rawText)) {
    switch (tok.kind) {
      case "keyword":
        parts.push(`\\textbf{${escapeLatexText(tok.value)}}`);
        break;
      case "text":
        parts.push(formatLatexTextSlice(tok.value));
        break;
      case "math": {
        const expr = tok.value.trim();
        if (expr) {
          // Separate adjacent math spans so `\alpha` + `x` cannot fuse into `\alphax`
          if (prevKind === "math") parts.push(" ");
          parts.push(expr);
        }
        break;
      }
    }
    prevKind = tok.kind;
  }

  return `${line.lineNo}.\\quad & ${parts.join("")}`;
}

/** Replaces raw `|` / `\|` inside inline math so GFM table cells never split on pipes. */
function escapeTableMathPipes(math: string): string {
  return math.replace(/\\?\||\|/g, (match, offset: number, src: string) => {
    const next = src[offset + match.length];
    const pad = next && /[A-Za-z]/.test(next) ? " " : "";
    return (match === "\\|" ? "\\Vert" : "\\vert") + pad;
  });
}

/** Converts an algorithm line into portable GFM mdast nodes with preserved indent, bold keywords, and inline math. */
function renderAlgLineMdast(line: AlgLine): any[] {
  const out: any[] = [];
  if (line.indent > 0) {
    out.push({ type: "text", value: "\u2003".repeat(line.indent) });
  }

  for (const tok of tokenizeAlgorithmLine(line.rawText)) {
    switch (tok.kind) {
      case "keyword":
        out.push({ type: "strong", children: [{ type: "text", value: tok.value }] });
        break;
      case "text":
        out.push({ type: "text", value: tok.value });
        break;
      case "math":
        out.push({ type: "inlineMath", value: escapeTableMathPipes(tok.value) });
        break;
    }
  }

  return out;
}

/** Reconstructs raw text from an mdast node while restoring `$...$` math delimiters. */
function extractMathPreservingText(node: any): string {
  if (!node) return "";
  if (node.type === "inlineMath") return `$${node.value ?? ""}$`;
  if (node.type === "math") return `$$${node.value ?? ""}$$`;
  if (typeof node.value === "string") return node.value;
  if (Array.isArray(node.children)) {
    return node.children.map(extractMathPreservingText).join("");
  }
  return "";
}

/**
 * Extracts raw algorithm body lines:
 * - Fenced code blocks (` ```text `) inside `:::algorithm` are read verbatim.
 * - Unfenced `:::algorithm` containers slice `ctx.source` between the opening and
 *   closing `:::` fences so leading indentation and `$...$` math stay intact.
 */
function extractRawAlgorithmBody(ctx: DocContext, node: any): string {
  if (node.children?.length === 1 && node.children[0].type === "code") {
    return node.children[0].value ?? "";
  }

  const startOffset = node.position?.start?.offset;
  const endOffset = node.position?.end?.offset;
  if (
    typeof ctx.source === "string" &&
    typeof startOffset === "number" &&
    typeof endOffset === "number" &&
    startOffset >= 0 &&
    endOffset <= ctx.source.length &&
    startOffset < endOffset
  ) {
    const lineStart = ctx.source.lastIndexOf("\n", startOffset - 1) + 1;
    const linePrefix = ctx.source.slice(lineStart, startOffset);
    const lines = ctx.source.slice(startOffset, endOffset).split(/\r?\n/);
    if (lines.length >= 2) {
      const stripPrefix = (line: string) =>
        linePrefix && line.startsWith(linePrefix) ? line.slice(linePrefix.length) : line;
      const inner = lines.slice(1).map(stripPrefix);
      if (inner.length > 0 && /^\s*:+\s*$/.test(inner[inner.length - 1])) {
        inner.pop();
      }
      return inner.join("\n");
    }
  }

  return (node.children ?? []).map(extractMathPreservingText).join("\n");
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
export function algorithmPlugin(options: AlgorithmPluginOptions = {}): DocPlugin {
  const rawFormat: AlgorithmRawFormat = options.rawFormat ?? "aligned";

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

        const rawBody = extractRawAlgorithmBody(ctx, node);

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

    transformRaw(ctx: DocContext, ast: any) {
      const isZh = (ctx.config.site?.lang?.toLowerCase() ?? "en").startsWith("zh");
      const headerLabel = isZh ? "伪代码" : "Pseudocode";

      visit(ast, "containerDirective", (node: any, index, parent) => {
        if (node.name !== "algorithm" || !parent || typeof index !== "number") {
          return;
        }
        const parsed: ParsedAlgorithm | undefined = node.data?.algorithm;
        if (!parsed) return;

        const bodyNode =
          rawFormat === "table"
            ? {
                type: "table",
                align: ["right", "left"],
                children: [
                  {
                    type: "tableRow",
                    children: [
                      { type: "tableCell", children: [] },
                      { type: "tableCell", children: [{ type: "text", value: headerLabel }] },
                    ],
                  },
                  ...parsed.lines.map((line) => ({
                    type: "tableRow",
                    children: [
                      { type: "tableCell", children: [{ type: "text", value: String(line.lineNo) }] },
                      { type: "tableCell", children: renderAlgLineMdast(line) },
                    ],
                  })),
                ],
              }
            : {
                type: "math",
                value: [
                  "\\begin{aligned}",
                  ...parsed.lines.map((line, i) =>
                    renderAlgLineLatex(line) + (i < parsed.lines.length - 1 ? " \\\\" : ""),
                  ),
                  "\\end{aligned}",
                ].join("\n"),
              };

        const replacement: any[] = [
          rawAnchor(parsed.id),
          {
            type: "paragraph",
            children: [{ type: "strong", children: [{ type: "text", value: parsed.title }] }],
          },
          bodyNode,
        ];
        if (parsed.caption) {
          replacement.push({
            type: "paragraph",
            children: [{ type: "emphasis", children: [{ type: "text", value: parsed.caption }] }],
          });
        }

        parent.children.splice(index, 1, ...replacement);
        return index + replacement.length;
      });
    },
  };
}
