import fs from "node:fs/promises";
import path from "node:path";
import { codeToHtml } from "shiki";
import { visit } from "unist-util-visit";

import { escapeHtml, extractText } from "../core/parser.js";
import type { DocContext, DocPlugin } from "../core/types.js";

interface ResolvedCodeSlice {
  code: string;
  lang: string;
  displayPath: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  localId?: string;
}

const EXT_TO_LANG: Record<string, string> = {
  ".py": "python",
  ".cu": "cpp",
  ".cuh": "cpp",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".c": "c",
  ".h": "cpp",
  ".hpp": "cpp",
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".rs": "rust",
  ".go": "go",
  ".sh": "bash",
};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extracts lines between `// @region: <name>` (or `# @region: <name>`)
 * and `// @endregion: <name>` (or `# @endregion: <name>`).
 */
function extractRegion(
  content: string,
  regionName: string,
): { code: string; startLine: number; endLine: number; lineCount: number } | null {
  const lines = content.split(/\r?\n/);
  const escaped = escapeRegExp(regionName);
  const startRe = new RegExp(`(?://|#)\\s*@region:\\s*${escaped}(?:$|\\s)`);
  const endRe = new RegExp(`(?://|#)\\s*@endregion:\\s*${escaped}(?:$|\\s)`);

  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startIdx === -1 && startRe.test(lines[i])) {
      startIdx = i + 1;
    } else if (startIdx !== -1 && endRe.test(lines[i])) {
      endIdx = i;
      break;
    }
  }

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return null;
  const sliced = lines.slice(startIdx, endIdx);
  return {
    code: sliced.join("\n"),
    startLine: startIdx + 1,
    endLine: endIdx,
    lineCount: sliced.length,
  };
}

/**
 * Drift-free source code embedding plugin (`::code[...]`).
 *
 * Supported syntaxes:
 *   1. Shorthand: ::code[@infra/mini_qwen3/accounting.py#count_params]{id="code-qwen3-params" caption="..."}
 *   2. Explicit : ::code{repo="infra" file="mini_qwen3/accounting.py" region="count_params" id="..."}
 */
export function codeRefPlugin(): DocPlugin {
  return {
    name: "code-ref",
    handles: { leaf: ["code"] },

    async collect(ctx: DocContext, ast: any) {
      const nodes: any[] = [];
      visit(ast, "leafDirective", (node: any) => {
        if (node.name === "code") nodes.push(node);
      });

      for (const node of nodes) {
        let repoName: string | undefined = node.attributes?.repo;
        let relFile: string | undefined = node.attributes?.file;
        let region: string | undefined = node.attributes?.region;

        const spec = extractText(node).trim();
        if (!repoName && spec.startsWith("@")) {
          const slashIdx = spec.indexOf("/");
          if (slashIdx > 1) {
            repoName = spec.slice(1, slashIdx).trim();
            const rest = spec.slice(slashIdx + 1).trim();
            const [f, r] = rest.split("#");
            relFile = f?.trim();
            region = r?.trim() || region;
          }
        }

        if (!repoName || !relFile) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "code-ref",
            message: `Invalid ::code directive "${spec}". Use "::code[@repo/path#region]" or "::code{repo=... file=...}"`,
            line: node.position?.start?.line,
          });
          continue;
        }

        const repoRootConfig = ctx.config.repos?.[repoName];
        if (!repoRootConfig) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "code-ref",
            message: `Unknown repo "${repoName}" in ::code`,
            line: node.position?.start?.line,
          });
          continue;
        }

        // Guard against path traversal (`..` or absolute paths escaping repoRoot)
        const resolvedRepoRoot = path.resolve(ctx.config.rootDir, repoRootConfig);
        const absPath = path.resolve(resolvedRepoRoot, relFile);
        const relCheck = path.relative(resolvedRepoRoot, absPath);
        if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "code-ref",
            message: `Path "${relFile}" escapes configured repo "${repoName}"`,
            line: node.position?.start?.line,
          });
          continue;
        }

        let fileContent: string;
        try {
          fileContent = await fs.readFile(absPath, "utf8");
        } catch {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "code-ref",
            message: `Source file not found: ${relFile}`,
            line: node.position?.start?.line,
          });
          continue;
        }

        let code = fileContent.trimEnd();
        let startLine = 1;
        let lineCount = code.split(/\r?\n/).length;
        let endLine = lineCount;

        if (region) {
          const slice = extractRegion(fileContent, region.trim());
          if (!slice) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "code-ref",
              message: `Region "@region: ${region}" not found or empty in ${relFile}`,
              line: node.position?.start?.line,
            });
            continue;
          }
          code = slice.code;
          startLine = slice.startLine;
          endLine = slice.endLine;
          lineCount = slice.lineCount;
        }

        const ext = path.extname(relFile).toLowerCase();
        const lang = node.attributes?.lang ?? EXT_TO_LANG[ext] ?? "text";
        const localId: string | undefined = node.attributes?.id;
        const caption: string =
          node.attributes?.caption ?? `${relFile} (L${startLine}–L${endLine})`;

        const resolved: ResolvedCodeSlice = {
          code,
          lang,
          displayPath: `${relFile}:L${startLine}-L${endLine}`,
          startLine,
          endLine,
          lineCount,
          localId,
        };
        node.data = { ...node.data, codeSlice: resolved, caption };

        if (localId) {
          const previewSnippet = code.split("\n").slice(0, 8).join("\n");
          ctx.symbols.register(
            {
              id: `${ctx.docId}#${localId}`,
              docId: ctx.docId,
              localId,
              kind: "code",
              title: caption,
              summary: `${relFile} (L${startLine}–L${endLine})`,
              previewHtml: [
                `<div class="markc-card-kicker">${escapeHtml(resolved.displayPath)}</div>`,
                `<div class="markc-card-title">${escapeHtml(caption)}</div>`,
                `<pre class="markc-card-code"><code>${escapeHtml(previewSnippet)}</code></pre>`,
              ].join(""),
              url: `${ctx.docId}.html#${localId}`,
              meta: { lineCount, startLine, endLine, file: relFile },
            },
            node.position?.start?.line,
          );
        }
      }
    },

    async transformWeb(ctx: DocContext, ast: any) {
      const targets: Array<{ node: any; index: number; parent: any }> = [];
      visit(ast, "leafDirective", (node: any, index, parent) => {
        if (node.name === "code" && parent && typeof index === "number") {
          targets.push({ node, index, parent });
        }
      });

      for (const { node, index, parent } of targets) {
        const slice: ResolvedCodeSlice | undefined = node.data?.codeSlice;
        if (!slice) continue;

        const caption: string = node.data?.caption ?? slice.displayPath;
        const localId = slice.localId;

        const lineTransformer = {
          line(hastLine: any, lineNumber: number) {
            hastLine.properties["data-line"] = String(lineNumber);
            if (localId) {
              hastLine.properties["data-markc-symbol"] =
                `${ctx.docId}#${localId}:L${lineNumber}`;
            }
          },
        };

        // Use Shiki dual-themes (CSS variables) so dark mode needs zero CSS invert hacks
        let highlighted: string;
        try {
          highlighted = await codeToHtml(slice.code, {
            lang: slice.lang,
            themes: { light: "github-light", dark: "github-dark" },
            defaultColor: "light",
            transformers: [lineTransformer],
          });
        } catch {
          highlighted = await codeToHtml(slice.code, {
            lang: "text",
            themes: { light: "github-light", dark: "github-dark" },
            defaultColor: "light",
            transformers: [lineTransformer],
          });
        }

        const idAttr = slice.localId
          ? ` id="${escapeHtml(slice.localId)}" data-markc-symbol="${escapeHtml(`${ctx.docId}#${slice.localId}`)}"`
          : "";

        parent.children[index] = {
          type: "html",
          value: [
            `<figure class="markc-code"${idAttr}>`,
            `  <figcaption class="markc-code-header"><span>${escapeHtml(caption)}</span><span class="markc-code-path">${escapeHtml(slice.displayPath)}</span></figcaption>`,
            `  ${highlighted}`,
            `</figure>`,
          ].join("\n"),
        };
      }
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any, index, parent) => {
        if (node.name !== "code" || !parent || typeof index !== "number") return;
        const slice: ResolvedCodeSlice | undefined = node.data?.codeSlice;
        if (!slice) return;

        parent.children[index] = {
          type: "code",
          lang: slice.lang,
          value: slice.code,
        };
      });
    },
  };
}
