import fs from "node:fs/promises";
import path from "node:path";
import { codeToHtml } from "shiki";
import { visit } from "unist-util-visit";

import { escapeHtml, extractText } from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext, DocPlugin } from "../core/types.js";

interface ResolvedCodeSlice {
  code: string;
  lang: string;
  displayPath: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  localId?: string;
  /** 1-based line numbers inside `code` that remain visible by default when `focus` is set. */
  focusedLines?: Set<number>;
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

const REGION_START_RE = /^\s*(?:\/\/|#)\s*@region:\s*(\S+)\s*$/;
const REGION_END_RE = /^\s*(?:\/\/|#)\s*@endregion:\s*(\S+)\s*$/;

/** Removes common leading whitespace across all non-empty lines. */
function dedentLines(lines: string[]): string[] {
  let minIndent = Infinity;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const match = line.match(/^(\s*)/);
    const indent = match ? match[1].length : 0;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return lines;
  return lines.map((line) =>
    line.trim().length === 0 ? "" : line.slice(minIndent),
  );
}

interface ExtractedSlice {
  code: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  /** Map from nested `@region` name to 1-based line numbers inside the cleaned `code`. */
  subRegions: Map<string, Set<number>>;
}

/**
 * Cleans nested `@region` / `@endregion` markers from a raw slice of lines,
 * applies common-indent dedenting, and records the 1-based line indices of
 * every nested region inside the resulting code.
 */
function cleanAndIndexSlice(
  rawLines: string[],
  firstSourceLine: number,
  lastSourceLine: number,
): ExtractedSlice {
  const cleaned: string[] = [];
  const active = new Set<string>();
  const subRegions = new Map<string, Set<number>>();

  for (const rawLine of rawLines) {
    const startMatch = rawLine.match(REGION_START_RE);
    if (startMatch) {
      const name = startMatch[1];
      active.add(name);
      if (!subRegions.has(name)) subRegions.set(name, new Set());
      continue;
    }
    const endMatch = rawLine.match(REGION_END_RE);
    if (endMatch) {
      active.delete(endMatch[1]);
      continue;
    }

    cleaned.push(rawLine);
    const lineNo = cleaned.length;
    for (const name of active) {
      subRegions.get(name)!.add(lineNo);
    }
  }

  const dedented = dedentLines(cleaned);
  return {
    code: dedented.join("\n"),
    startLine: firstSourceLine,
    endLine: lastSourceLine,
    lineCount: dedented.length,
    subRegions,
  };
}

/**
 * Extracts lines between `// @region: <name>` (or `# @region: <name>`)
 * and `// @endregion: <name>` (or `# @endregion: <name>`), stripping nested
 * region markers and recording their line indices for `focus="..."`.
 */
function extractRegion(
  content: string,
  regionName: string,
): ExtractedSlice | null {
  const lines = content.split(/\r?\n/);

  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startIdx === -1) {
      const m = lines[i].match(REGION_START_RE);
      if (m && m[1] === regionName) startIdx = i + 1;
    } else {
      const m = lines[i].match(REGION_END_RE);
      if (m && m[1] === regionName) {
        endIdx = i;
        break;
      }
    }
  }

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return null;
  const extracted = cleanAndIndexSlice(
    lines.slice(startIdx, endIdx),
    startIdx + 1,
    endIdx,
  );
  if (extracted.lineCount === 0) return null;
  return extracted;
}

/**
 * Drift-free source code embedding plugin (`::code[...]`).
 *
 * Supported syntaxes:
 *   1. Shorthand: ::code[@infra/mini_qwen3/accounting.py#count_params]{id="code-qwen3-params" caption="..."}
 *   2. Explicit : ::code{repo="infra" file="mini_qwen3/accounting.py" region="count_params" id="..."}
 *   3. Focused  : ::code[@infra/file.py#outer]{focus="sub1,sub2"} — shows focused sub-regions by default
 *                 with clickable fold gaps to reveal the full runnable slice in place.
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
          focusedLines,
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
        const focusedLines = slice.focusedLines;

        const lineTransformer = {
          line(hastLine: any, lineNumber: number) {
            hastLine.properties["data-line"] = String(lineNumber);
            if (localId) {
              hastLine.properties["data-markc-symbol"] =
                `${ctx.docId}#${localId}:L${lineNumber}`;
            }
          },
          code(hastCode: any) {
            if (!focusedLines) return;
            const lineNodes = (hastCode.children ?? []).filter(
              (child: any) => child.type === "element",
            );
            const nextChildren: any[] = [];
            let groupId = 0;
            let i = 0;

            while (i < lineNodes.length) {
              const lineNo = Number(lineNodes[i].properties?.["data-line"] ?? i + 1);
              if (focusedLines.has(lineNo)) {
                nextChildren.push(lineNodes[i]);
                i++;
                continue;
              }

              const start = i;
              while (i < lineNodes.length) {
                const ln = Number(lineNodes[i].properties?.["data-line"] ?? i + 1);
                if (focusedLines.has(ln)) break;
                i++;
              }
              const count = i - start;
              const gid = String(groupId++);

              nextChildren.push({
                type: "element",
                tagName: "button",
                properties: {
                  type: "button",
                  className: ["markc-code-gap"],
                  "data-fold-group": gid,
                  "aria-expanded": "false",
                },
                children: [
                  {
                    type: "text",
                    value: `⋯ 展开 ${count} 行`,
                  },
                ],
              });

              for (let k = start; k < i; k++) {
                const lineEl = lineNodes[k];
                const existing = Array.isArray(lineEl.properties.className)
                  ? lineEl.properties.className
                  : lineEl.properties.className
                    ? [lineEl.properties.className]
                    : [];
                lineEl.properties.className = [...existing, "is-folded"];
                lineEl.properties["data-fold-group"] = gid;
                nextChildren.push(lineEl);
              }
            }

            hastCode.children = nextChildren;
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
        const focusClass = focusedLines ? " has-focus" : "";
        const toggleBtn = focusedLines
          ? `<button type="button" class="markc-code-toggle" data-label-expand="展开全部 (${slice.lineCount} 行)" data-label-collapse="仅看核心" aria-expanded="false">展开全部 (${slice.lineCount} 行)</button>`
          : "";

        parent.children[index] = {
          type: "html",
          value: [
            `<figure class="markc-code${focusClass}"${idAttr}>`,
            `  <figcaption class="markc-code-header"><span>${escapeHtml(caption)}</span><span class="markc-code-meta"><span class="markc-code-path">${escapeHtml(slice.displayPath)}</span>${toggleBtn}</span></figcaption>`,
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
        if (slice.localId) {
          parent.children.splice(index, 0, rawAnchor(slice.localId));
          return index + 2;
        }
      });
    },
  };
}
