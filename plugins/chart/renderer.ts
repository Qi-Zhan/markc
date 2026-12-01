import * as Plot from "@observablehq/plot";
import { JSDOM } from "jsdom";

import { escapeHtml } from "../../core/parser.js";
import { buildChartMarks } from "./marks.js";
import type { ChartRow, ParsedChartSpec, RenderPalette } from "./types.js";

const WEB_PALETTE: RenderPalette = {
  accent: "var(--accent)",
  baseline: "var(--baseline)",
  surfaceBg: "var(--surface-elevated)",
  grid: "var(--border)",
  fg: "var(--fg)",
  seriesColors: ["var(--accent)", "#c2410c", "#0f766e", "#6d28d9", "#b45309"],
};

const STATIC_PALETTE: RenderPalette = {
  accent: "#1a4b9c",
  baseline: "#b94a12",
  surfaceBg: "#ffffff",
  grid: "#e6e3da",
  fg: "#16181d",
  seriesColors: ["#1a4b9c", "#c2410c", "#0f766e", "#6d28d9", "#b45309"],
};

// Shared JSDOM document for build-time Observable Plot SVG rendering
const sharedDom = new JSDOM("<!doctype html><html><body></body></html>");

/**
 * Schema-driven hover banner for any chart datum (zero hardcoded column names).
 * Displays: `[series ·] x [· label] — y yLabel` plus any extra CSV columns and `note`.
 */
function buildMetricHtml(spec: ParsedChartSpec, row: ChartRow): string {
  const titleParts: string[] = [];
  if (row.facet) titleParts.push(row.facet);
  if (row.series) titleParts.push(row.series);
  if (row.label && row.label !== String(row.xVal)) {
    titleParts.push(
      spec.isCategoricalX ? `${row.xVal} · ${row.label}` : row.label,
    );
  } else {
    titleParts.push(String(row.xVal));
  }

  const structuralCols = new Set([
    spec.xCol,
    spec.yCol,
    spec.seriesCol,
    spec.facetCol,
    spec.labelCol,
    spec.annotateCol,
    spec.targetCol,
    spec.noteCol,
  ]);

  const extraMeta: string[] = [];
  const xStr = String(row.xVal);
  if (!spec.isCategoricalX && !(row.label && row.label.includes(xStr))) {
    extraMeta.push(`${spec.xCol}=${xStr}`);
  }
  for (const [col, val] of Object.entries(row.raw)) {
    if (!structuralCols.has(col) && val !== "") {
      extraMeta.push(`${col}=${val}`);
    }
  }

  const metaSuffix =
    extraMeta.length > 0 ? ` · ${escapeHtml(extraMeta.join(", "))}` : "";
  const noteHtml = row.note ? `<br/><span>${escapeHtml(row.note)}</span>` : "";

  return `<div class="markc-card-metric"><strong>${escapeHtml(titleParts.join(" · "))}</strong> — ${escapeHtml(String(row.yVal))} ${escapeHtml(spec.yLabel)}${metaSuffix}${noteHtml}</div>`;
}

/**
 * Renders a `ParsedChartSpec` into crisp SVG HTML via `@observablehq/plot`.
 * - Web mode (`forStaticExport=false`): uses CSS variables + stamps `data-markc-*` hooks.
 * - Static mode (`forStaticExport=true`): resolves concrete colors for standalone `.svg` files.
 */
export function renderPlotHtml(
  spec: ParsedChartSpec,
  forStaticExport: boolean,
  width = 720,
): string {
  const palette = forStaticExport ? STATIC_PALETTE : WEB_PALETTE;
  const hasSeries = Boolean(spec.seriesCol);
  const idxTitle = (_d: ChartRow, i: number) => `__MARKC_IDX_${i}__`;

  const compact = width < 500;
  const marginRight = spec.endLabels ? (compact ? 84 : 92) : 44;
  const { marks: bodyMarks, xDefaults, yDefaults, height } = buildChartMarks(
    spec,
    { palette, hasSeries, idxTitle, forStaticExport, marginRight },
  );

  const marks: any[] = [];

  if (spec.baselineValue !== undefined) {
    marks.push(
      Plot.ruleY([spec.baselineValue], {
        stroke: palette.baseline,
        strokeDasharray: "5,4",
        strokeWidth: 1.4,
      }),
      Plot.text([spec.baselineValue], {
        y: (d: number) => d,
        text: () =>
          `${spec.baselineLabel} · ${spec.baselineValue} ${spec.yLabel}`,
        frameAnchor: "left",
        dy: -8,
        dx: 6,
        fill: palette.baseline,
        fontWeight: 500,
      }),
    );
  }
  marks.push(...bodyMarks);

  const hasFacet = Boolean(spec.facetCol);
  const isGroupedBar = spec.mark === "bar" && hasSeries && !hasFacet;
  const uniqueXDomain = spec.isCategoricalX
    ? Array.from(new Set(spec.rows.map((r) => String(r.xVal))))
    : undefined;
  const uniqueSeriesDomain = hasSeries
    ? Array.from(new Set(spec.rows.map((r) => r.series).filter((s): s is string => Boolean(s))))
    : undefined;
  const uniqueFacetDomain = hasFacet
    ? Array.from(new Set(spec.rows.map((r) => r.facet).filter((f): f is string => Boolean(f))))
    : isGroupedBar
      ? uniqueXDomain
      : undefined;

  const xConfig: Record<string, unknown> = {
    label: spec.xLabel ?? null,
    line: false,
    ...xDefaults,
  };
  if (spec.xScale) {
    xConfig.type = spec.xScale;
  } else if (spec.isCategoricalX && !xConfig.type) {
    xConfig.type = "point";
    xConfig.padding = 0.25;
  }
  if (isGroupedBar && uniqueSeriesDomain) {
    xConfig.domain = uniqueSeriesDomain;
  } else if (!xConfig.domain && spec.isCategoricalX && uniqueXDomain) {
    xConfig.domain = uniqueXDomain;
  }

  const fxConfig =
    uniqueFacetDomain && uniqueFacetDomain.length > 0
      ? {
          domain: uniqueFacetDomain,
          label: spec.facetLabel ?? null,
          padding: 0.14,
        }
      : undefined;

  const yConfig: Record<string, unknown> = {
    label: spec.yLabel,
    grid: true,
    nice: true,
    ...yDefaults,
  };
  if (spec.yScale) {
    yConfig.type = spec.yScale;
    if (spec.yScale === "log") delete yConfig.zero;
  }

  const rendered = Plot.plot({
    document: sharedDom.window.document,
    width,
    height: compact ? 224 : height ?? 290,
    marginTop: fxConfig ? 36 : 28,
    marginRight,
    marginBottom: xConfig.label ? 42 : 34,
    marginLeft: spec.endLabels ? (compact ? 27 : 38) : 52,
    style: {
      background: forStaticExport ? "#ffffff" : "transparent",
      color: palette.fg,
      fontFamily: spec.endLabels ? "system-ui, sans-serif" : forStaticExport
        ? "JetBrains Mono, SFMono-Regular, Menlo, monospace"
        : "var(--font-mono)",
      fontSize: "11px",
    },
    x: xConfig,
    ...(fxConfig ? { fx: fxConfig } : {}),
    y: yConfig,
    ...(hasSeries
      ? {
          color: {
            legend: !forStaticExport && !spec.endLabels,
            ...(uniqueSeriesDomain ? { domain: uniqueSeriesDomain } : {}),
            range: spec.endLabels
              ? [forStaticExport ? "#286688" : "var(--plot-blue, #286688)",
                 forStaticExport ? "#a45332" : "var(--plot-rust, #a45332)", ...palette.seriesColors.slice(2)]
              : palette.seriesColors,
          },
        }
      : {}),
    marks,
  });

  // Stamp interactive attributes onto every plotted datum element & remove native `<title>`
  const titleNodes = Array.from(rendered.querySelectorAll("title"));
  for (const tNode of titleNodes) {
    const m = (tNode.textContent ?? "").match(/^__MARKC_IDX_(\d+)__$/);
    if (!m) continue;
    const row = spec.rows[Number(m[1])];
    const parentEl = tNode.parentElement;
    tNode.remove();
    if (!row || !parentEl) continue;

    if (!forStaticExport) {
      const cls = row.resolvedSymbolId
        ? "markc-plot-mark is-clickable"
        : "markc-plot-mark";
      parentEl.setAttribute("class", cls);
      parentEl.setAttribute("data-markc-metric", buildMetricHtml(spec, row));
      if (row.resolvedSymbolId) {
        parentEl.setAttribute("data-markc-ref", row.resolvedSymbolId);
      }
    }
  }

  if (forStaticExport) {
    // Plot now returns the plot SVG itself. Its HTML legend cannot travel inside
    // an SVG image, so include the same ordinal color mapping in native SVG.
    const svg = rendered as SVGSVGElement;
    svg.removeAttribute("xmlns"); // XMLSerializer supplies the namespace declaration.
    if (uniqueSeriesDomain?.length && !spec.endLabels) {
      const plotHeight = Number(svg.getAttribute("height"));
      const totalHeight = plotHeight + 18 * uniqueSeriesDomain.length + 8;
      svg.setAttribute("height", String(totalHeight));
      svg.setAttribute("viewBox", `0 0 ${width} ${totalHeight}`);
      const legend = sharedDom.window.document.createElementNS(svg.namespaceURI, "g");
      legend.setAttribute("aria-label", "color legend");
      uniqueSeriesDomain.forEach((series, index) => {
        const y = plotHeight + index * 18 + 4;
        const color = palette.seriesColors[index % palette.seriesColors.length];
        legend.insertAdjacentHTML("beforeend",
          `<rect x="52" y="${y}" width="11" height="11" fill="${color}"/>` +
          `<text x="70" y="${y + 10}" text-anchor="start">${escapeHtml(series)}</text>`);
      });
      svg.appendChild(legend);
    }
    // Image viewers may ignore the CSS background on a standalone SVG.
    const background = sharedDom.window.document.createElementNS(svg.namespaceURI, "rect");
    background.setAttribute("width", "100%");
    background.setAttribute("height", "100%");
    background.setAttribute("fill", palette.surfaceBg);
    svg.prepend(background);
    return new sharedDom.window.XMLSerializer().serializeToString(svg);
  }

  return rendered.outerHTML;
}
