import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";

import { resolveAssetUrl } from "../../core/static-assets.js";
import { rawAnchor } from "../../core/raw-emitter.js";
import { escapeHtml } from "../../core/parser.js";
import type { DocContext, DocPlugin } from "../../core/types.js";
import { MARK_REGISTRY } from "./marks.js";
import { renderPlotHtml } from "./renderer.js";
import type { ChartMarkKind, ChartRow, ParsedChartSpec } from "./types.js";

export type { ChartMarkKind, ChartRow, ParsedChartSpec };

/** Quote-aware RFC 4180 CSV line splitter. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsv(csvText: string): Array<Record<string, string>> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = splitCsvLine(line);
    const row: Record<string, string> = Object.create(null);
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? "";
    });
    return row;
  });
}

/**
 * Interactive Chart plugin (`:::chart{...}:::`) backed by Observable Plot.
 *
 * Lifecycle:
 *   - Pass 1 (`collect`): reads CSV, infers axis types, validates numeric fields
 *   - Pass 2 (`resolve`): statically checks every `target` against SymbolTable
 *   - Web (`transformWeb`): renders inline SSR SVG with `data-markc-*` hooks
 *   - Raw (`transformRaw`): links `fallback` image or auto-emits standalone `.svg`
 */
export function chartPlugin(): DocPlugin {
  return {
    name: "chart",
    handles: { container: ["chart"] },

    async collect(ctx: DocContext, ast: any) {
      const nodes: any[] = [];
      visit(ast, "containerDirective", (node: any) => {
        if (node.name === "chart") nodes.push(node);
      });

      let unnamedCounter = 0;
      const seenChartIds = new Set<string>();

      for (const node of nodes) {
        const attrs = node.attributes ?? {};
        const id: string = attrs.id ?? `chart-${unnamedCounter++}`;
        if (seenChartIds.has(id)) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "chart",
            message: `Duplicate chart id "${id}" in document`,
            line: node.position?.start?.line,
          });
          continue;
        }
        seenChartIds.add(id);

        const rawMark = (attrs.mark ?? attrs.type ?? "line") as ChartMarkKind;
        if (!MARK_REGISTRY.has(rawMark)) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "chart",
            message: `Unsupported chart mark "${rawMark}" in chart "${id}"`,
            line: node.position?.start?.line,
          });
          continue;
        }

        const src: string | undefined = attrs.src;
        if (!src) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "chart",
            message: `:::chart{id="${id}"} is missing required "src" attribute`,
            line: node.position?.start?.line,
          });
          continue;
        }

        const csvPath = path.resolve(ctx.config.rootDir, src);
        ctx.watchFile?.(csvPath);
        let csvText: string;
        try {
          csvText = await fs.readFile(csvPath, "utf8");
        } catch {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "chart",
            message: `Chart CSV not found: ${src}`,
            line: node.position?.start?.line,
          });
          continue;
        }

        const csvRows = parseCsv(csvText);
        if (csvRows.length === 0) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "chart",
            message: `Chart CSV "${src}" contains no data rows`,
            line: node.position?.start?.line,
          });
          continue;
        }

        const xCol: string = attrs.x ?? (rawMark === "roofline" ? "ai" : "step");
        const yCol: string = attrs.y ?? "tflops";
        const seriesCol: string | undefined = attrs.series;
        const endLabels = attrs.endLabels === "true";
        if (endLabels && (rawMark !== "line" || !seriesCol)) {
          ctx.reportError({ docId: ctx.docId, plugin: "chart", line: node.position?.start?.line,
            message: `Chart "${id}" needs mark="line" and a series column for endLabels` });
          continue;
        }
        const facetCol: string | undefined = attrs.facet;
        const labelCol: string | undefined = attrs.label ?? "label";
        const annotateCol: string = attrs.annotate ?? "annotate";
        const targetCol: string = attrs.target ?? "target";
        const noteCol: string = attrs.note ?? "note";

        // Annotation columns are optional unless explicitly configured.
        const columns = {
          x: xCol, y: yCol, series: seriesCol, facet: facetCol,
          label: attrs.label, annotate: attrs.annotate, target: attrs.target, note: attrs.note,
        };
        const missing = Object.entries(columns).filter(
          ([, col]) => col !== undefined && !Object.hasOwn(csvRows[0], col),
        );
        if (missing.length > 0) {
          const names = missing.map(([key, col]) => `${key}="${col}"`).join(", ");
          ctx.reportError({
            docId: ctx.docId, plugin: "chart", line: node.position?.start?.line,
            message: `Chart "${id}" CSV "${src}" is missing columns: ${names}`,
          });
          continue;
        }

        const allNumericX = csvRows.every(r => Number.isFinite(Number(r[xCol])));
        const isCategoricalX = !allNumericX && rawMark !== "roofline";

        const parsedRows: ChartRow[] = [];
        for (let rIdx = 0; rIdx < csvRows.length; rIdx++) {
          const r = csvRows[rIdx];
          const empty = [xCol, seriesCol, facetCol].find(col => col !== undefined && !r[col]);
          if (empty !== undefined) {
            ctx.reportError({
              docId: ctx.docId, plugin: "chart", line: node.position?.start?.line,
              message: `Chart "${id}" row ${rIdx + 2} is missing a value in "${empty}"`,
            });
            continue;
          }
          const yVal = Number(r[yCol]);
          if (!r[yCol]?.trim() || !Number.isFinite(yVal)) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "chart",
              message: `Chart "${id}" row ${rIdx + 2} has non-numeric "${yCol}" value "${r[yCol] ?? ""}"`,
              line: node.position?.start?.line,
            });
            continue;
          }

          const xVal = isCategoricalX ? r[xCol] : Number(r[xCol]);
          if (!isCategoricalX && !Number.isFinite(xVal as number)) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "chart",
              message: `Chart "${id}" row ${rIdx + 2} has non-numeric "${xCol}" value "${r[xCol] ?? ""}"`,
              line: node.position?.start?.line,
            });
            continue;
          }

          parsedRows.push({
            raw: r,
            xVal,
            yVal,
            series: seriesCol ? r[seriesCol] || undefined : undefined,
            facet: facetCol ? r[facetCol] || undefined : undefined,
            label: labelCol ? r[labelCol] || undefined : undefined,
            annotate: r[annotateCol] || undefined,
            note: r[noteCol] || undefined,
            target: r[targetCol] || undefined,
          });
        }

        const baselineValue = attrs.baseline ? Number(attrs.baseline) : undefined;
        if (baselineValue !== undefined && !Number.isFinite(baselineValue)) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "chart",
            message: `Chart "${id}" has non-numeric baseline "${attrs.baseline}"`,
            line: node.position?.start?.line,
          });
          continue;
        }

        let fallbackImage = attrs.fallback;
        if (fallbackImage && !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(fallbackImage)) {
          fallbackImage = await resolveAssetUrl(ctx, path.resolve(ctx.config.rootDir, fallbackImage), {
            docId: ctx.docId, plugin: "chart", line: node.position?.start?.line,
            message: `Chart fallback asset not found: "${fallbackImage}"`,
          });
        }

        const spec: ParsedChartSpec = {
          id,
          mark: rawMark,
          title: attrs.title,
          xCol,
          yCol,
          seriesCol,
          endLabels,
          facetCol,
          facetLabel: attrs.facetLabel,
          labelCol,
          annotateCol,
          targetCol,
          noteCol,
          xScale: attrs.xScale,
          yScale: attrs.yScale,
          xLabel: attrs.xLabel,
          yLabel: attrs.yLabel ?? attrs.yUnit ?? "TFLOP/s",
          baselineValue,
          baselineLabel: attrs.baselineLabel ?? "Baseline",
          peakFlops: attrs.peakFlops ? Number(attrs.peakFlops) : undefined,
          memBw: attrs.memBw ? Number(attrs.memBw) : undefined,
          fallbackImage,
          isCategoricalX,
          rows: parsedRows,
        };

        node.data = { ...node.data, chartSpec: spec };
      }
    },

    resolve(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any) => {
        if (node.name !== "chart") return;
        const spec: ParsedChartSpec | undefined = node.data?.chartSpec;
        if (!spec) return;

        for (const row of spec.rows) {
          if (!row.target) continue;
          const sym = ctx.symbols.resolve(row.target, ctx.docId);
          if (!sym) {
            ctx.reportError({
              docId: ctx.docId,
              plugin: "chart",
              message: `Chart "${spec.id}" point "${row.xVal}" points to unknown symbol "${row.target}"`,
              line: node.position?.start?.line,
            });
            continue;
          }
          row.resolvedSymbolId = sym.id;
          ctx.referencedSymbols.add(sym.id);
        }

        ctx.widgets[spec.id] = {
          id: spec.id,
          mark: spec.mark,
          title: spec.title ?? spec.id,
          pointCount: spec.rows.length,
        };
      });
    },

    transformWeb(_ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any, index, parent) => {
        if (node.name !== "chart" || !parent || typeof index !== "number") return;
        const spec: ParsedChartSpec | undefined = node.data?.chartSpec;
        if (!spec) return;

        const plotHtml = renderPlotHtml(spec, false);
        const caption = spec.title ? `<figcaption>${escapeHtml(spec.title)}</figcaption>` : "";
        const plot = `<div class="markc-plot-wrap">${plotHtml}</div>`;
        const compactPlot = spec.endLabels
          ? `<div class="markc-plot-wrap markc-plot-compact">${renderPlotHtml(spec, false, 360)}</div>`
          : "";
        const lines = [
          `<figure class="markc-widget${spec.endLabels ? " markc-line-figure" : ""}" id="${escapeHtml(spec.id)}" data-widget-type="${escapeHtml(spec.mark)}" data-widget-id="${escapeHtml(spec.id)}">`,
          ...(spec.endLabels ? [caption, plot, compactPlot] : [plot, caption]),
        ];
        lines.push(`</figure>`);
        parent.children[index] = {
          type: "html",
          value: lines.join("\n"),
        };
      });
    },

    transformRaw(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any, index, parent) => {
        if (node.name !== "chart" || !parent || typeof index !== "number") return;
        const spec: ParsedChartSpec | undefined = node.data?.chartSpec;
        if (!spec) return;

        let imageUrl = spec.fallbackImage;
        if (!imageUrl) {
          imageUrl = `assets/charts/${ctx.docId}/${encodeURIComponent(spec.id)}.svg`;
          ctx.rawAssets[imageUrl] = renderPlotHtml(spec, true);
          imageUrl = encodeURI(imageUrl);
        }

        parent.children.splice(index, 1, rawAnchor(spec.id), {
          type: "paragraph",
          children: [
            {
              type: "image",
              url: imageUrl,
              alt: spec.title ?? spec.id,
            },
          ],
        });
        return index + 2;
      });
    },
  };
}
