/**
 * Shared types for the modular `chart` plugin (`plugins/chart/`).
 */

export type ChartMarkKind =
  | "line"
  | "step-line"
  | "bar"
  | "bar-stack"
  | "scatter"
  | "roofline";

export interface ChartRow {
  raw: Record<string, string>;
  xVal: number | string;
  yVal: number;
  series?: string;
  facet?: string;
  label?: string;
  annotate?: string;
  note?: string;
  target?: string;
  resolvedSymbolId?: string;
}

export interface ParsedChartSpec {
  id: string;
  mark: ChartMarkKind;
  title?: string;
  xCol: string;
  yCol: string;
  seriesCol?: string;
  endLabels?: boolean;
  facetCol?: string;
  facetLabel?: string;
  labelCol?: string;
  annotateCol: string;
  targetCol: string;
  noteCol: string;
  xScale?: "linear" | "log" | "symlog" | "band" | "point";
  yScale?: "linear" | "log" | "symlog";
  xLabel?: string;
  yLabel: string;
  baselineValue?: number;
  baselineLabel: string;
  peakFlops?: number;
  memBw?: number;
  fallbackImage?: string;
  isCategoricalX: boolean;
  rows: ChartRow[];
}

export interface RenderPalette {
  accent: string;
  baseline: string;
  surfaceBg: string;
  grid: string;
  fg: string;
  seriesColors: string[];
}

export interface MarkBuildContext {
  palette: RenderPalette;
  hasSeries: boolean;
  forStaticExport?: boolean;
  marginRight?: number;
  /** Encodes each datum's row index so the SSR post-pass can stamp `data-markc-*` attributes. */
  idxTitle: (d: ChartRow, i: number) => string;
}

export interface MarkBuildOutput {
  marks: any[];
  xDefaults?: Record<string, unknown>;
  yDefaults?: Record<string, unknown>;
  height?: number;
}

export type ChartMarkBuilder = (
  spec: ParsedChartSpec,
  ctx: MarkBuildContext,
) => MarkBuildOutput;
