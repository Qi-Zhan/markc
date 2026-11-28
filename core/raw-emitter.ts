import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkStringify from "remark-stringify";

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
