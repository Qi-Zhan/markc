import { codeToHtml } from "shiki";
import { visit } from "unist-util-visit";

import { escapeHtml } from "../core/parser.js";
import type { DocContext, DocPlugin } from "../core/types.js";

const PLAIN_DIAGRAM_LANGS = new Set(["", "text", "txt", "ascii", "plaintext"]);

/**
 * Highlights standard Markdown fenced code blocks (` ```cpp `, ` ```python `, etc.)
 * with Shiki dual-themes on the Web backend, while giving ` ```text ` ASCII box-drawing
 * diagrams a tight schematic `<pre class="markc-diagram">` layout.
 *
 * Raw Markdown backend is untouched (fenced code blocks stay standard Markdown).
 */
export function fencedCodePlugin(): DocPlugin {
  return {
    name: "fenced-code",

    async transformWeb(_ctx: DocContext, ast: any) {
      const targets: Array<{ node: any; index: number; parent: any }> = [];

      visit(ast, "code", (node: any, index, parent) => {
        if (parent && typeof index === "number") {
          targets.push({ node, index, parent });
        }
      });

      for (const { node, index, parent } of targets) {
        const rawLang = String(node.lang ?? "").trim().toLowerCase();
        const code: string = String(node.value ?? "");

        if (PLAIN_DIAGRAM_LANGS.has(rawLang)) {
          parent.children[index] = {
            type: "html",
            value: `<pre class="markc-diagram"><code>${escapeHtml(code)}</code></pre>`,
          };
          continue;
        }

        const langAlias = rawLang === "cuda" || rawLang === "cu" ? "cpp" : rawLang;
        let highlighted: string;
        try {
          highlighted = await codeToHtml(code, {
            lang: langAlias,
            themes: { light: "github-light", dark: "github-dark" },
            defaultColor: "light",
          });
        } catch {
          parent.children[index] = {
            type: "html",
            value: `<pre class="markc-diagram"><code>${escapeHtml(code)}</code></pre>`,
          };
          continue;
        }

        parent.children[index] = {
          type: "html",
          value: highlighted,
        };
      }
    },
  };
}
