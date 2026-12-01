import * as Plot from "@observablehq/plot";

import type {
  ChartMarkBuilder,
  ChartMarkKind,
  ChartRow,
  MarkBuildContext,
  MarkBuildOutput,
  ParsedChartSpec,
} from "./types.js";

/**
 * Extensible Mark Registry for `:::chart`.
 *
 * Adding a new chart type (e.g., heatmap, box-plot, timeline) only requires
 * registering a pure builder function here — no changes to the plugin lifecycle
 * or the SVG post-processing pipeline.
 */
/**
 * Geometry-driven callout annotations for any row with a non-empty `annotate` string:
 * - Local valleys (strictly lower than both neighbors) sit below the dot;
 * - Points on a rising slope or near the right edge anchor upper-left (`textAnchor: "end"`)
 *   so labels stay in open whitespace above the curve instead of crossing the rising line;
 * - Local peaks sit cleanly centered above the dot.
 */
function buildCalloutTextMarks(
  rows: ChartRow[],
  palette: MarkBuildContext["palette"],
): any[] {
  const annotated = rows
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) => Boolean(row.annotate));
  if (annotated.length === 0) return [];

  const yValues = rows.map((r) => r.yVal);
  const ySpan = Math.max(1e-6, Math.max(...yValues) - Math.min(...yValues));

  const upperLeft: ChartRow[] = [];
  const peakCenter: ChartRow[] = [];
  const peakRight: ChartRow[] = [];
  const below: ChartRow[] = [];

  for (const { row, idx } of annotated) {
    const prevY = idx > 0 ? rows[idx - 1].yVal : row.yVal;
    const nextY = idx + 1 < rows.length ? rows[idx + 1].yVal : row.yVal;
    const isValley =
      idx > 0 && idx + 1 < rows.length && row.yVal < prevY && row.yVal < nextY;
    const isPeak =
      idx > 0 && idx + 1 < rows.length && row.yVal > prevY && row.yVal > nextY;
    const nearRight = rows.length >= 6 && idx >= rows.length - 2;
    const risingRight = idx + 1 < rows.length && nextY - row.yVal > ySpan * 0.03;

    if (isValley) {
      below.push(row);
    } else if (nearRight) {
      peakRight.push(row);
    } else if (risingRight) {
      upperLeft.push(row);
    } else if (isPeak) {
      // If another annotated point sits just to the right and higher/close, lean upper-left
      const hasCloseRight = annotated.some(
        (other) => other.idx > idx && other.idx - idx <= Math.max(2, Math.round(rows.length * 0.12)),
      );
      if (hasCloseRight) {
        upperLeft.push(row);
      } else {
        peakCenter.push(row);
      }
    } else {
      upperLeft.push(row);
    }
  }

  const baseStyle = {
    x: "xVal",
    y: "yVal",
    text: (d: ChartRow) => d.annotate ?? "",
    fill: palette.fg,
    stroke: palette.surfaceBg,
    strokeWidth: 3.5,
    fontSize: 10.5,
  };

  const out: any[] = [];
  if (upperLeft.length > 0) {
    out.push(
      Plot.text(upperLeft, {
        ...baseStyle,
        textAnchor: "end",
        dx: -7,
        dy: -10,
      }),
    );
  }
  if (peakCenter.length > 0) {
    out.push(
      Plot.text(peakCenter, {
        ...baseStyle,
        textAnchor: "middle",
        dy: -14,
      }),
    );
  }
  if (peakRight.length > 0) {
    out.push(
      Plot.text(peakRight, {
        ...baseStyle,
        textAnchor: "end",
        dx: -7,
        dy: -10,
        fontWeight: 600,
      }),
    );
  }
  if (below.length > 0) {
    out.push(
      Plot.text(below, {
        ...baseStyle,
        textAnchor: "middle",
        dy: 17,
      }),
    );
  }
  return out;
}

// Only the text positions move. The endpoints and paths keep their measured coordinates.
const separateEndLabels: Plot.RenderFunction = (index, scales, values, dims, context, next) => {
  const y = Array.from(values.y!);
  const order = Array.from(index).sort((a, b) => y[a] - y[b]);
  const top = dims.marginTop;
  const bottom = dims.height - dims.marginBottom;
  const gap = Math.min(16, (bottom - top) / Math.max(1, order.length - 1));
  let lower = top;
  for (const i of order) {
    y[i] = Math.max(y[i], lower);
    lower = y[i] + gap;
  }
  let upper = bottom;
  for (const i of order.reverse()) {
    y[i] = Math.min(y[i], upper);
    upper = y[i] - gap;
  }
  return next!(index, scales, Object.assign({}, values, { y }), dims, context);
};

const labeledLineBuilder: ChartMarkBuilder = (spec, { palette, idxTitle, forStaticExport, marginRight = 92 }) => {
  const groups = new Map<string | undefined, ChartRow[]>();
  for (const row of spec.rows) {
    if (!groups.has(row.series)) groups.set(row.series, []);
    groups.get(row.series)!.push(row);
  }

  const xy = { x: "xVal", y: "yVal" };
  const series = Array.from(groups.values());
  const endpoints = series.map(rows => rows[rows.length - 1]);
  const number = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
  const marks = series.map((rows, i) => Plot.line(rows, {
    ...xy, stroke: "series", strokeWidth: 1.9, strokeDasharray: i % 2 ? "5,3" : undefined,
  }));
  return {
    height: 284,
    xDefaults: { labelAnchor: "center", labelArrow: "none", tickSize: 3, tickPadding: 6 },
    yDefaults: {
      labelArrow: "none", tickSize: 0, tickPadding: 8, inset: 4,
      ...(spec.yScale === "log" ? { base: 2 } : {}),
    },
    marks: [
      ...marks,
      Plot.dot(endpoints, { ...xy, r: 2.7, fill: "series" }),
      Plot.text(endpoints, {
        ...xy, text: (row: ChartRow) => `${row.series ?? ""}  ${number.format(row.yVal)}`.trim(),
        fill: "series", textAnchor: "start", dx: 9, fontSize: 12, fontWeight: 600,
        lineWidth: (marginRight - 16) / 12, textOverflow: "ellipsis-middle",
        render: separateEndLabels,
      }),
      ...buildCalloutTextMarks(spec.rows, palette),
      ...(forStaticExport ? [] : [Plot.dot(spec.rows, {
        ...xy, r: 3, fill: "series", stroke: "series", fillOpacity: 0, strokeOpacity: 0,
        pointerEvents: "all", title: idxTitle, className: "markc-line-samples",
      })]),
    ],
  };
};

const lineBuilder: ChartMarkBuilder = (spec, ctx) => {
  if (spec.endLabels) return labeledLineBuilder(spec, ctx);
  const { palette, hasSeries, idxTitle } = ctx;
  const marks: any[] = [];
  const dotRadius = spec.rows.length > 18 ? 3.8 : 5;

  if (!hasSeries) {
    marks.push(
      Plot.areaY(spec.rows, {
        x: "xVal",
        y: "yVal",
        fill: palette.accent,
        fillOpacity: 0.065,
      }),
    );
  }

  marks.push(
    Plot.line(spec.rows, {
      x: "xVal",
      y: "yVal",
      ...(hasSeries ? { stroke: "series", z: "series" } : { stroke: palette.accent }),
      strokeWidth: 2.15,
    }),
    Plot.dot(spec.rows, {
      x: "xVal",
      y: "yVal",
      r: dotRadius,
      fill: hasSeries ? "series" : palette.surfaceBg,
      stroke: hasSeries ? "series" : palette.accent,
      strokeWidth: 2,
      title: idxTitle,
    }),
    ...buildCalloutTextMarks(spec.rows, palette),
  );

  return { marks, yDefaults: { zero: true } };
};

const barBuilder: ChartMarkBuilder = (spec, ctx) => {
  const { palette, hasSeries, idxTitle } = ctx;
  const hasFacet = Boolean(spec.facetCol);
  const isStacked = spec.mark === "bar-stack";
  const isGrouped = !isStacked && hasSeries;
  // Within an explicit facet, reserve one band per (category, series).
  const band = (x: string | number, series?: string) => JSON.stringify([x, series]);
  const xField = isGrouped && hasFacet
    ? (row: ChartRow) => band(row.xVal, row.series)
    : isGrouped ? "series" : "xVal";
  const fxField = hasFacet ? "facet" : isGrouped ? "xVal" : undefined;

  const marks: any[] = [
    Plot.barY(spec.rows, {
      x: xField,
      ...(fxField ? { fx: fxField } : {}),
      y: "yVal",
      fill: hasSeries ? "series" : palette.accent,
      rx: isStacked ? 1.5 : 3,
      insetLeft: isStacked ? 2 : 0,
      insetRight: isStacked ? 2 : 0,
      title: idxTitle,
    }),
    Plot.ruleY([0], { stroke: palette.grid }),
  ];

  // Top-of-bar annotations (summing stacked segments per (facet, x) cell when stacked)
  const annotatedRows = spec.rows.filter((r) => Boolean(r.annotate));
  if (annotatedRows.length > 0) {
    if (isStacked) {
      const totals = new Map<string, { xVal: string | number; facet?: string; yTotal: number; text: string }>();
      for (const r of spec.rows) {
        const key = `${r.facet ?? ""}::${String(r.xVal)}`;
        const entry = totals.get(key) ?? { xVal: r.xVal, facet: r.facet, yTotal: 0, text: "" };
        entry.yTotal += r.yVal;
        if (r.annotate) entry.text = r.annotate;
        totals.set(key, entry);
      }
      const labels = Array.from(totals.values()).filter((d) => Boolean(d.text));
      marks.push(
        Plot.text(labels, {
          x: "xVal",
          ...(hasFacet ? { fx: "facet" } : {}),
          y: "yTotal",
          text: "text",
          dy: -7,
          fill: palette.fg,
          fontSize: 10.5,
          fontWeight: 550,
        }),
      );
    } else {
      marks.push(
        Plot.text(annotatedRows, {
          x: xField,
          ...(fxField ? { fx: fxField } : {}),
          y: "yVal",
          text: (d: ChartRow) => d.annotate ?? "",
          dy: -7,
          fill: palette.fg,
          fontSize: 10.5,
          fontWeight: 550,
        }),
      );
    }
  }

  const categories = Array.from(new Set(spec.rows.map(r => r.xVal)));
  const series = Array.from(new Set(spec.rows.map(r => r.series)));
  const groupedScale = isGrouped && hasFacet ? {
    domain: categories.flatMap(x => series.map(s => band(x, s))),
    ticks: categories.map(x => band(x, series[Math.floor(series.length / 2)])),
    tickFormat: (key: string) => String(JSON.parse(key)[0]),
  } : undefined;

  return {
    marks,
    xDefaults: {
      type: "band",
      padding: hasFacet ? 0.22 : 0.25,
      ...groupedScale,
    },
    yDefaults: { zero: true },
  };
};

const scatterBuilder: ChartMarkBuilder = (spec, ctx) => {
  const { palette, hasSeries, idxTitle } = ctx;
  return {
    marks: [
      Plot.dot(spec.rows, {
        x: "xVal",
        y: "yVal",
        r: 5.5,
        fill: hasSeries ? "series" : palette.surfaceBg,
        stroke: hasSeries ? "series" : palette.accent,
        strokeWidth: 2.1,
        title: idxTitle,
      }),
    ],
  };
};

const rooflineBuilder: ChartMarkBuilder = (spec, ctx) => {
  const { palette, hasSeries, idxTitle } = ctx;
  const peak = spec.peakFlops ?? 312;
  const bw = spec.memBw ?? 2.0; // TB/s == TFLOP/s per (FLOP/Byte)
  const ridge = peak / bw;

  const xs = spec.rows.map((r) => Number(r.xVal)).filter((v) => v > 0);
  const minX = Math.min(0.5, ...xs) * 0.7;
  const maxX = Math.max(ridge * 3, ...xs) * 1.35;

  const curvePts: Array<{ x: number; y: number }> = [];
  const steps = 80;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const x = minX * Math.pow(maxX / minX, t);
    curvePts.push({ x, y: Math.min(peak, x * bw) });
  }
  curvePts.push({ x: ridge, y: peak });
  curvePts.sort((a, b) => a.x - b.x);

  // Alternate label placement (above vs below) when neighbors are close in log-X
  const sorted = spec.rows
    .map((r, idx) => ({ idx, logX: Math.log10(Math.max(1e-6, Number(r.xVal))) }))
    .sort((a, b) => a.logX - b.logX);
  const labelDy = new Array<number>(spec.rows.length).fill(-11);
  for (let k = 1; k < sorted.length; k++) {
    if (sorted[k].logX - sorted[k - 1].logX < 0.28) {
      if (labelDy[sorted[k - 1].idx] < 0) {
        labelDy[sorted[k].idx] = 14;
      }
    }
  }

  const aboveRows = spec.rows.filter((_, idx) => labelDy[idx] < 0);
  const belowRows = spec.rows.filter((_, idx) => labelDy[idx] > 0);

  return {
    height: 330,
    xDefaults: {
      type: "log",
      grid: true,
      label: spec.xLabel ?? "Arithmetic Intensity (FLOP/Byte)",
    },
    yDefaults: { type: "log" },
    marks: [
      Plot.line(curvePts, {
        x: "x",
        y: "y",
        stroke: palette.baseline,
        strokeWidth: 1.8,
      }),
      Plot.ruleX([ridge], {
        stroke: palette.grid,
        strokeDasharray: "4,4",
      }),
      Plot.text([{ x: ridge, y: peak }], {
        x: "x",
        y: "y",
        text: () => `Ridge ${Math.round(ridge)} FLOP/B (${peak} TFLOP/s)`,
        dy: -10,
        fill: palette.baseline,
      }),
      Plot.dot(spec.rows, {
        x: "xVal",
        y: "yVal",
        r: 5.5,
        fill: hasSeries ? "series" : palette.surfaceBg,
        stroke: hasSeries ? "series" : palette.accent,
        strokeWidth: 2.2,
        title: idxTitle,
      }),
      Plot.text(aboveRows, {
        x: "xVal",
        y: "yVal",
        text: (d: ChartRow) => d.label ?? String(d.xVal),
        dy: -11,
        fill: palette.fg,
        stroke: palette.surfaceBg,
        strokeWidth: 3,
      }),
      Plot.text(belowRows, {
        x: "xVal",
        y: "yVal",
        text: (d: ChartRow) => d.label ?? String(d.xVal),
        dy: 14,
        fill: palette.fg,
        stroke: palette.surfaceBg,
        strokeWidth: 3,
      }),
    ],
  };
};

export const MARK_REGISTRY = new Map<ChartMarkKind, ChartMarkBuilder>([
  ["line", lineBuilder],
  ["step-line", lineBuilder],
  ["bar", barBuilder],
  ["bar-stack", barBuilder],
  ["scatter", scatterBuilder],
  ["roofline", rooflineBuilder],
]);

export function buildChartMarks(
  spec: ParsedChartSpec,
  ctx: MarkBuildContext,
): MarkBuildOutput {
  const builder = MARK_REGISTRY.get(spec.mark) ?? lineBuilder;
  return builder(spec, ctx);
}
