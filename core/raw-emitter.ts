import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkStringify from "remark-stringify";

import { escapeHtml } from "./parser.js";

/**
 * Backend B: Serializes a downgraded mdast tree back into clean, portable GFM Markdown.
 */
const rawStringifier = unified()
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkStringify, {
    bullet: "-",
    fences: true,
    listItemIndent: "one",
    rule: "-",
  });

export function emitRawMarkdown(ast: any): string {
  return String(rawStringifier.stringify(ast)).trimEnd() + "\n";
}

/** A portable destination for symbols that lose their HTML wrapper in Markdown. */
export function rawAnchor(id: string) {
  return { type: "html", value: `<a id="${escapeHtml(id)}"></a>` };
}
