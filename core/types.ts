/**
 * Layer 1 Core Types for `markc`.
 *
 * Design philosophy (like a small compiler):
 *   1. Every referenceable item (heading, equation, code slice, paper, chart point)
 *      is represented uniformly as a `SymbolEntry`.
 *   2. Every feature is a `DocPlugin` with explicit directive ownership (`handles`)
 *      and four lifecycle hooks:
 *        Pass 1 (single-file) : collect()
 *        Pass 2 (cross-file)  : resolve()
 *        Backend A (Web IR)   : transformWeb()
 *        Backend B (Raw MD)   : transformRaw()
 *   3. Layer 1 knows NOTHING about frontend themes or site layouts.
 */

export type SymbolKind =
  | "heading"
  | "equation"
  | "code"
  | "bib"
  | "chart-point"
  | "callout"
  | "figure"
  | "custom";

export interface SymbolEntry {
  /** Fully-qualified unique ID, e.g. "gemm#step22" or "bib#dao2022flashattention". */
  id: string;
  /** Document namespace ("gemm", "model", or "bib" for global bibliography). */
  docId: string;
  /** Local ID inside the namespace, e.g. "step22". */
  localId: string;
  kind: SymbolKind;
  /** Short human-readable title shown in hover cards and raw Markdown links. */
  title: string;
  /** Plain-text 1-2 line summary (used by raw Markdown & fallback tooltips). */
  summary: string;
  /** Pre-rendered semantic HTML snippet shown inside the Web HoverCard. */
  previewHtml: string;
  /** Target link path for Web navigation, e.g. "gemm.html#step22". */
  url: string;
  /** Optional plugin-specific metadata (e.g. authors, year, arxiv url, lineCount). */
  meta?: Record<string, unknown>;
}

export interface CompileError {
  docId: string;
  plugin: string;
  message: string;
  line?: number;
}

export type DocLayout = "doc" | "slides";

export interface SiteConfig {
  /** Site title used for `<title>` and generated index heading. */
  title?: string;
  /** Top-left navbar brand label (defaults to `title`, then root directory name). */
  brand?: string;
  /** Favicon path relative to `rootDir` (e.g. `"assets/favicon.svg"`). */
  favicon?: string;
  /** Optional GitHub repository shown in the navbar (owner/repo or HTTPS URL). */
  githubRepo?: string;
  /** Default document layout (`"doc"` for editorial articles, `"slides"` for presentations). */
  layout?: DocLayout;
  /** Root `index.html` behavior: `"list"` (chapter list) or `"first"` (render first doc directly). */
  index?: "list" | "first";
  /** HTML `<html lang="...">` attribute (defaults to `"zh-CN"`). */
  lang?: string;
}

export interface DocGroup {
  /** Group / part heading shown on the generated index page (e.g. "Part I · 基础篇"). */
  title: string;
  /** Optional short description shown under the group heading on the index page. */
  description?: string;
  /** Markdown inputs belonging to this group (file, file list, directory, or glob). */
  docs: string | string[];
}

export type DocEntry = string | DocGroup;
export type DocsInput = string | DocEntry[];

export interface PageGroup {
  title: string;
  description?: string;
}

export interface MarkcConfig {
  /** Base directory for resolving relative paths in this config. */
  rootDir: string;
  /** Optional site presentation settings (brand, title, favicon, index mode). */
  site?: SiteConfig;
  /**
   * Markdown inputs (relative to rootDir or absolute).
   * Accepts individual `.md` files, directories (recursively scanned for `.md`),
   * glob patterns (e.g. `"docs/*.md"`, `"docs/**\/*.md"`), or grouped sections
   * (`{ title, description?, docs }[]`).
   */
  docs: DocsInput;
  /** Optional BibTeX bibliography file path. */
  bib?: string;
  /** Named source code repositories, e.g. { infra: "../ai-infra-from-zero-to-hero" }. */
  repos?: Record<string, string>;
  /**
   * Optional static asset directory (or list of directories) relative to `rootDir`,
   * e.g. `"assets"`. Copied into `dist/web/` and `dist/raw/` preserving relative paths.
   */
  assets?: string | string[];
  /** Public base URL used when downgrading cross-doc refs in Raw Markdown. */
  baseUrl?: string;
  /** Output directory (defaults to "<rootDir>/dist"). */
  outDir?: string;
  /** Registered plugins executed in order. */
  plugins: DocPlugin[];
}

/** Declarative project config accepted by `markc.config.{ts,mjs,js,json}` (zero imports needed). */
export type UserMarkcConfig = Omit<MarkcConfig, "rootDir" | "plugins"> & {
  rootDir?: string;
  plugins?: DocPlugin[];
};

export interface ProjectContext {
  /** Register a plugin input before reading it, so preview can also recover from missing files. */
  watchFile?(absolutePath: string): void;
  config: MarkcConfig;
  symbols: SymbolRegistry;
  errors: CompileError[];
  /** Referenced local files, keyed by absolute source path. */
  assetFiles: Map<string, string>;
  /** Shared plugin state across the whole workspace (e.g. parsed BibTeX map). */
  store: Map<string, unknown>;
  reportError(err: CompileError): void;
}

export interface DocContext extends ProjectContext {
  docId: string;
  filePath: string;
  title: string;
  /** Resolved presentation layout (`"doc"` or `"slides"`), validated once by the compiler. */
  layout: DocLayout;
  /** Raw Markdown body (after frontmatter stripping) used to parse this document's AST. */
  source?: string;
  frontmatter: Record<string, unknown>;
  /** Tracks which fully-qualified symbol IDs this document references (for minimal Web bundles). */
  referencedSymbols: Set<string>;
  /** Tracks BibTeX keys cited in this document (in order of first appearance). */
  citedBibKeys: string[];
  /** Structured interactive widget payloads emitted for Layer 2/3, keyed by widget ID. */
  widgets: Record<string, unknown>;
  /** Static files (e.g. `assets/roofline.svg`) emitted alongside Raw Markdown exports. */
  rawAssets: Record<string, string>;
  /** Absolute paths of Web-only assets (e.g. widget scripts) excluded from Raw Markdown exports. */
  webOnlyAssets: Set<string>;
}

export interface SymbolRegistry {
  register(entry: SymbolEntry, line?: number): void;
  get(fullId: string): SymbolEntry | undefined;
  /** Resolves "step22" / "#step22" (local to currentDocId) or "model#kv-cache" (cross-document). */
  resolve(rawRef: string, currentDocId: string): SymbolEntry | undefined;
  all(): Record<string, SymbolEntry>;
  pick(ids: Iterable<string>): Record<string, SymbolEntry>;
}

/** Declares which Markdown directives (`:name`, `::name`, `:::name`) a plugin owns. */
export interface DirectiveHandles {
  text?: string[];
  leaf?: string[];
  container?: string[];
}

export interface DocPlugin {
  name: string;
  /** Explicit registry of directives claimed by this plugin (unclaimed directives error at compile time). */
  handles?: DirectiveHandles;
  /** Runs once per project before Pass 1 (e.g. load references.bib). */
  init?(ctx: ProjectContext): Promise<void> | void;
  /** Pass 1 (single-file): register symbols, load external code/data. */
  collect?(ctx: DocContext, ast: any): Promise<void> | void;
  /** Pass 2 (cross-file linker): resolve references and report errors. */
  resolve?(ctx: DocContext, ast: any): void;
  /** Backend A: rewrite AST nodes into semantic Web HTML / widget hooks. */
  transformWeb?(ctx: DocContext, ast: any): Promise<void> | void;
  /** Backend B: downgrade custom nodes into pure standard GFM Markdown. */
  transformRaw?(ctx: DocContext, ast: any): void;
}

export interface WebPageIR {
  docId: string;
  title: string;
  /** Document presentation layout (omitted or `"doc"` for articles, `"slides"` for decks). */
  layout?: DocLayout;
  /** Optional group / part metadata when declared via grouped `config.docs`. */
  group?: PageGroup;
  frontmatter: Record<string, unknown>;
  html: string;
  /** Only the symbols actually referenced (or defined) on this page. */
  symbols: Record<string, SymbolEntry>;
  widgets: Record<string, unknown>;
}

export interface XrefManifest {
  version: "1";
  symbols: Record<string, SymbolEntry>;
}

export interface CompileResult {
  pages: WebPageIR[];
  rawMarkdown: Record<string, string>;
  rawAssets: Record<string, string>;
  /** Absolute paths of Web-only assets excluded when exporting Raw Markdown. */
  webOnlyAssets: string[];
  assetFiles?: Record<string, string>;
  xref: XrefManifest;
  errors: CompileError[];
}
