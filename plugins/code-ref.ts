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

/** Crisp 14x14 Rust mdBook-style eye / eye-off icons for toggling hidden lines. */
const FOLD_ICON_SVG =
  '<svg class="markc-code-icon-expand" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>' +
  '<svg class="markc-code-icon-collapse" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>';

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

interface RegionDiagnostic {
  message: string;
  sourceLine: number;
}

interface ExtractedSlice {
  code: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  /** Map from nested `@region` name to 1-based line numbers inside the cleaned `code`. */
  subRegions: Map<string, Set<number>>;
  diagnostics: RegionDiagnostic[];
}

/**
 * Cleans nested `@region` / `@endregion` markers from a raw slice of lines,
 * validates that every nested region is properly opened and closed, applies
 * common-indent dedenting, and records 1-based line indices inside `code`.
 */
function cleanAndIndexSlice(
  rawLines: string[],
  firstSourceLine: number,
  lastSourceLine: number,
): ExtractedSlice {
  const cleaned: string[] = [];
  const cleanedSourceLines: number[] = [];
  const active = new Map<string, number>(); // regionName -> source line number
  const subRegions = new Map<string, Set<number>>();
  const diagnostics: RegionDiagnostic[] = [];

  type BlankEntry = { text: string; sourceLine: number; regions: string[] };
  let gapSegments: BlankEntry[][] = [];
  let currentGap: BlankEntry[] = [];
  let markerInGap = false;

  const emitEntry = (text: string, sourceLine: number, regions: Iterable<string>) => {
    cleaned.push(text);
    cleanedSourceLines.push(sourceLine);
    const lineNo = cleaned.length;
    for (const name of regions) {
      subRegions.get(name)!.add(lineNo);
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const sourceLine = firstSourceLine + i;

    const startMatch = rawLine.match(REGION_START_RE);
    if (startMatch) {
      const name = startMatch[1];
      if (active.has(name)) {
        diagnostics.push({
          message: `Duplicate open "@region: ${name}" at line ${sourceLine} (already opened at line ${active.get(name)})`,
          sourceLine,
        });
      } else {
        active.set(name, sourceLine);
      }
      if (!subRegions.has(name)) subRegions.set(name, new Set());
      markerInGap = true;
      if (currentGap.length > 0) {
        gapSegments.push(currentGap);
        currentGap = [];
      }
      continue;
    }

    const endMatch = rawLine.match(REGION_END_RE);
    if (endMatch) {
      const name = endMatch[1];
      if (!active.has(name)) {
        diagnostics.push({
          message: `Unexpected "@endregion: ${name}" at line ${sourceLine} with no matching "@region: ${name}"`,
          sourceLine,
        });
      } else {
        active.delete(name);
      }
      markerInGap = true;
      if (currentGap.length > 0) {
        gapSegments.push(currentGap);
        currentGap = [];
      }
      continue;
    }

    if (rawLine.trim().length === 0) {
      currentGap.push({ text: rawLine, sourceLine, regions: Array.from(active.keys()) });
      continue;
    }

    // Flush blank lines before this non-blank line (skipping leading blanks at slice start).
    // When interior @region/@endregion markers split a blank run (e.g. ruff PEP 8 spacing
    // before and after a marker comment), keep only the longest single segment instead of
    // concatenating them into 4+ blank lines.
    if (cleaned.length > 0) {
      if (markerInGap) {
        if (currentGap.length > 0) gapSegments.push(currentGap);
        let best: BlankEntry[] = [];
        for (const seg of gapSegments) {
          if (seg.length > best.length) best = seg;
        }
        for (const entry of best) {
          emitEntry(entry.text, entry.sourceLine, entry.regions);
        }
      } else {
        for (const entry of currentGap) {
          emitEntry(entry.text, entry.sourceLine, entry.regions);
        }
      }
    }
    gapSegments = [];
    currentGap = [];
    markerInGap = false;

    emitEntry(rawLine, sourceLine, active.keys());
  }

  for (const [name, openLine] of active.entries()) {
    diagnostics.push({
      message: `Unclosed "@region: ${name}" opened at line ${openLine} (missing "@endregion: ${name}")`,
      sourceLine: openLine,
    });
  }

  // Trim leading/trailing blank lines from each sub-region span.
  const trimmedSubRegions = new Map<string, Set<number>>();
  for (const [name, lineSet] of subRegions.entries()) {
    const sorted = Array.from(lineSet)
      .filter((ln) => ln >= 1 && ln <= cleaned.length)
      .sort((a, b) => a - b);
    let lo = 0;
    while (lo < sorted.length && cleaned[sorted[lo] - 1].trim().length === 0) {
      lo++;
    }
    let hi = sorted.length;
    while (hi > lo && cleaned[sorted[hi - 1] - 1].trim().length === 0) {
      hi--;
    }
    trimmedSubRegions.set(name, new Set(sorted.slice(lo, hi)));
  }

  const dedented = dedentLines(cleaned);
  return {
    code: dedented.join("\n"),
    startLine: cleaned.length > 0 ? cleanedSourceLines[0] : firstSourceLine,
    endLine: cleaned.length > 0 ? cleanedSourceLines[cleaned.length - 1] : lastSourceLine,
    lineCount: dedented.length,
    subRegions: trimmedSubRegions,
    diagnostics,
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

        const label: string | undefined = node.data?.label;
        const localId = slice.localId;
        const focusedLines = slice.focusedLines;

        const lineTransformer = {
          line(this: any, hastLine: any, lineNumber: number) {
            hastLine.properties["data-line"] = String(lineNumber);
            if (localId) {
              const localLineId = `${localId}:L${lineNumber}`;
              hastLine.properties.id = localLineId;
              hastLine.properties["data-markc-symbol"] =
                `${ctx.docId}#${localLineId}`;
            }
            if (focusedLines && !focusedLines.has(lineNumber)) {
              this.addClassToHast(hastLine, "is-folded");
            }
          },
          code(hastCode: any) {
            if (!focusedLines) return;
            // Drop inter-line text ("\n") nodes so `display: none` folded lines leave zero blank gaps
            hastCode.children = (hastCode.children ?? []).filter(
              (child: any) => child.type === "element",
            );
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
          ? `<button type="button" class="markc-code-toggle" aria-expanded="false" aria-label="Show full code" title="展开全部 (${slice.lineCount} 行)" data-title-expand="展开全部 (${slice.lineCount} 行)" data-title-collapse="收起折叠行">${FOLD_ICON_SVG}</button>`
          : "";

        const headerInner = label
          ? `<span>${escapeHtml(label)}</span><span class="markc-code-meta"><span class="markc-code-path">${escapeHtml(slice.displayPath)}</span>${toggleBtn}</span>`
          : `<span class="markc-code-path">${escapeHtml(slice.displayPath)}</span>${toggleBtn ? `<span class="markc-code-meta">${toggleBtn}</span>` : ""}`;

        parent.children[index] = {
          type: "html",
          value: [
            `<figure class="markc-code${focusClass}"${idAttr}>`,
            `  <figcaption class="markc-code-header">${headerInner}</figcaption>`,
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
