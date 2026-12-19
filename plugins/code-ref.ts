import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";

import { escapeHtml, extractText } from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext, DocPlugin } from "../core/types.js";
import { cleanAndIndexSlice, dedentLines, extractRegion, type ExtractedSlice } from "./code-ref/region.js";
import { renderCodeSlice, type ResolvedCodeSlice } from "./code-ref/render.js";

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

/**
 * Drift-free source code embedding plugin (`::code[...]`).
 *
 * Supported syntaxes:
 *   1. Shorthand: ::code[@infra/mini_qwen3/accounting.py#count_params]{id="code-qwen3-params" caption="..."}
 *   2. Explicit : ::code{repo="infra" file="mini_qwen3/accounting.py" region="count_params" id="..."}
 *   3. Focused  : ::code[@infra/file.py#outer]{focus="sub1,sub2"} — shows focused sub-regions by default
 *                 with a single mdBook-style eye icon in the header to toggle full source in place.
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

        ctx.watchFile?.(absPath);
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

        let extracted: ExtractedSlice;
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
          extracted = slice;
        } else {
          const allLines = fileContent.trimEnd().split(/\r?\n/);
          extracted = cleanAndIndexSlice(allLines, 1, allLines.length);
        }

        if (extracted.diagnostics.length > 0) {
          for (const diag of extracted.diagnostics) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "code-ref",
              message: `${relFile}: ${diag.message}`,
              line: node.position?.start?.line,
            });
          }
          continue;
        }

        const focusAttr: string | undefined = node.attributes?.focus;
        let focusedLines: Set<number> | undefined;
        if (focusAttr) {
          const focusNames = focusAttr
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const merged = new Set<number>();
          let hasInvalidFocus = false;
          for (const fname of focusNames) {
            const lineSet = extracted.subRegions.get(fname);
            if (!lineSet || lineSet.size === 0) {
              ctx.reportError({
                docId: ctx.docId,
                plugin: "code-ref",
                message: `Focus sub-region "@region: ${fname}" not found or empty inside ${relFile}${region ? `#${region}` : ""}`,
                line: node.position?.start?.line,
              });
              hasInvalidFocus = true;
              continue;
            }
            for (const ln of lineSet) merged.add(ln);
          }
          if (hasInvalidFocus) continue;
          if (merged.size > 0 && merged.size < extracted.lineCount) {
            focusedLines = merged;
          }
        }

        const { code, startLine, endLine, lineCount } = extracted;
        const ext = path.extname(relFile).toLowerCase();
        const lang = node.attributes?.lang ?? EXT_TO_LANG[ext] ?? "text";
        const localId: string | undefined = node.attributes?.id;
        const rawLabel = (node.attributes?.caption ?? node.attributes?.title)?.trim();
        const displayPath = `${relFile}:L${startLine}-L${endLine}`;
        const label =
          rawLabel && rawLabel !== relFile && rawLabel !== displayPath
            ? rawLabel
            : undefined;
        const symbolTitle = label ?? displayPath;

        const resolved: ResolvedCodeSlice = {
          code,
          lang,
          displayPath,
          startLine,
          endLine,
          lineCount,
          localId,
          focusedLines,
        };
        node.data = { ...node.data, codeSlice: resolved, label };

        if (localId) {
          const codeLines = code.split("\n");
          const previewSnippet = codeLines.slice(0, 8).join("\n");
          ctx.symbols.register(
            {
              id: `${ctx.docId}#${localId}`,
              docId: ctx.docId,
              localId,
              kind: "code",
              title: symbolTitle,
              summary: displayPath,
              previewHtml: [
                `<div class="markc-card-kicker">${escapeHtml(displayPath)}</div>`,
                ...(label ? [`<div class="markc-card-title">${escapeHtml(label)}</div>`] : []),
                `<pre class="markc-card-code"><code>${escapeHtml(previewSnippet)}</code></pre>`,
              ].join(""),
              url: `${ctx.docId}.html#${localId}`,
              meta: { lineCount, startLine, endLine, file: relFile },
            },
            node.position?.start?.line,
          );

          // Register every line (`docId#localId:L<n>`) so `:ref[...]{to="code-id:L42"}` resolves & jumps cleanly
          for (let i = 0; i < codeLines.length; i++) {
            const lineNo = i + 1;
            const localLineId = `${localId}:L${lineNo}`;
            const rawLine = codeLines[i];
            ctx.symbols.register(
              {
                id: `${ctx.docId}#${localLineId}`,
                docId: ctx.docId,
                localId: localLineId,
                kind: "code",
                title: `${symbolTitle} · Line ${lineNo}`,
                summary: rawLine.trim() || `Line ${lineNo}`,
                previewHtml: [
                  `<div class="markc-card-kicker">${escapeHtml(displayPath)} · L${lineNo}</div>`,
                  `<pre class="markc-card-code"><code>${escapeHtml(rawLine)}</code></pre>`,
                ].join(""),
                url: `${ctx.docId}.html#${localLineId}`,
                meta: {
                  rawAnchor: localId,
                  file: relFile,
                  line: lineNo,
                  lineOwner: localId,
                  lines: [lineNo],
                },
              },
              node.position?.start?.line,
            );
          }

          // Register every nested sub-region (`docId#localId:<subRegion>`) for drift-free multi-line refs
          for (const [subName, lineSet] of extracted.subRegions.entries()) {
            const sortedLines = Array.from(lineSet).sort((a, b) => a - b);
            if (sortedLines.length === 0) continue;
            const localSubId = `${localId}:${subName}`;
            const firstLine = sortedLines[0]!;
            const lastLine = sortedLines[sortedLines.length - 1]!;
            const rangeLabel =
              firstLine === lastLine ? `L${firstLine}` : `L${firstLine}-L${lastLine}`;
            const snippetLines = dedentLines(
              sortedLines.map((ln) => codeLines[ln - 1] ?? ""),
            );
            const snippet = snippetLines.join("\n");
            ctx.symbols.register(
              {
                id: `${ctx.docId}#${localSubId}`,
                docId: ctx.docId,
                localId: localSubId,
                kind: "code",
                title: `${symbolTitle} · ${rangeLabel}`,
                summary: `${displayPath} (${rangeLabel})`,
                previewHtml: [
                  `<div class="markc-card-kicker">${escapeHtml(displayPath)} · ${rangeLabel}</div>`,
                  `<pre class="markc-card-code"><code>${escapeHtml(snippet)}</code></pre>`,
                ].join(""),
                url: `${ctx.docId}.html#${localId}:L${firstLine}`,
                meta: {
                  rawAnchor: localId,
                  file: relFile,
                  region: subName,
                  lineOwner: localId,
                  lines: sortedLines,
                },
              },
              node.position?.start?.line,
            );
          }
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

        parent.children[index] = {
          type: "html",
          value: await renderCodeSlice(ctx.docId, slice, node.data?.label),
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
        if (slice.localId) {
          parent.children.splice(index, 0, rawAnchor(slice.localId));
          return index + 2;
        }
      });
    },
  };
}
