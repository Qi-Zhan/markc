import katex from "katex";
import { unified } from "unified";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkCjkStrikethrough from "remark-cjk-friendly-gfm-strikethrough/parseOnly";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";

/**
 * Layer 1 Frontend: Markdown + GFM + Math + Directives -> standard mdast tree.
 */
const mdParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  // Accept emphasis next to CJK punctuation in source while exporting ordinary GFM.
  .use(remarkCjkFriendly)
  .use(remarkCjkStrikethrough)
  .use(remarkMath)
  .use(remarkDirective);

export function parseMarkdown(source: string): any {
  return mdParser.parse(source);
}

/** Recursively extracts plain text from an mdast node (for summaries & slugs). */
export function extractText(node: any): string {
  if (!node) return "";
  if (typeof node.value === "string") return node.value;
  if (Array.isArray(node.children)) {
    return node.children.map(extractText).join("");
  }
  return "";
}

/** Minimal HTML escaping for safe semantic IR generation. */
export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Splits a string into plain-text and `$...$` inline-math segments (respecting `\$`
 * both outside and inside math spans).
 */
export function splitInlineMath(
  text: string,
): Array<{ isMath: boolean; value: string }> {
  const segments: Array<{ isMath: boolean; value: string }> = [];
  let buf = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] === "\\" && text[i + 1] === "$") {
      buf += "$";
      i += 2;
      continue;
    }
    if (text[i] === "$") {
      let close = -1;
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\\") {
          j++;
          continue;
        }
        if (text[j] === "$") {
          close = j;
          break;
        }
      }
      if (close === -1) {
        buf += "$";
        i++;
      } else {
        if (buf) {
          segments.push({ isMath: false, value: buf });
          buf = "";
        }
        segments.push({ isMath: true, value: text.slice(i + 1, close) });
        i = close + 1;
      }
    } else {
      buf += text[i];
      i++;
    }
  }
  if (buf) segments.push({ isMath: false, value: buf });
  return segments;
}

/** Renders a single inline LaTeX math expression to HTML via KaTeX. */
export function renderMathHtml(math: string): string {
  return katex.renderToString(math, {
    throwOnError: false,
    displayMode: false,
  });
}

/**
 * Splits a string into plain-text and `$...$` inline-math segments (respecting `\$`),
 * rendering math with KaTeX and escaping plain text.
 */
export function renderInlineMathHtml(
  text: string,
  transformText?: (escaped: string, index: number, total: number) => string,
): string {
  const segments = splitInlineMath(text);

  return segments
    .map((seg, idx) => {
      if (seg.isMath) {
        return renderMathHtml(seg.value);
      }
      const escaped = escapeHtml(seg.value);
      return transformText ? transformText(escaped, idx, segments.length) : escaped;
    })
    .join("");
}

/** Turns a Chinese/English heading title into a deterministic URL-safe slug. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}
