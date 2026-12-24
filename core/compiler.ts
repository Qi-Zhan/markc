import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";
import matter from "gray-matter";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeKatex from "rehype-katex";
import rehypeStringify from "rehype-stringify";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";

import { emitDocumentLinks, resolveDocumentLinks } from "./document-links.js";
import { conflictingInput, containsPath, excludedOutputs, prepareOutput } from "./output.js";
import { parseMarkdown, slugify } from "./parser.js";
import { emitRawMarkdown } from "./raw-emitter.js";
import { githubRepoSlug } from "./site-config.js";
import { configuredAssetPath, resolveAssetUrl, staticDirectories } from "./static-assets.js";
import { SymbolTable } from "./symbols.js";
import type {
  CompileError,
  CompileResult,
  DocContext,
  DocEntry,
  DocGroup,
  DocPlugin,
  DocsInput,
  MarkcConfig,
  PageGroup,
  ProjectContext,
  WebPageIR,
  XrefManifest,
} from "./types.js";

const DOC_ID_RE = /^[A-Za-z0-9_-]+$/;
const RESERVED_DOC_IDS = new Set(["index", "bib", "xref"]);
const GLOB_MAGIC_RE = /[*?[\]{}]/;
const IGNORED_DIRS = new Set(["node_modules"]);

const naturalCompare = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Recursively collects `.md` files inside a directory, skipping hidden entries. */
async function collectMarkdownFiles(dirPath: string, outputs: string[]): Promise<string[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => naturalCompare(a.name, b.name));

  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (outputs.includes(fullPath)) continue;
    if (entry.isDirectory()) {
      files.push(...(await collectMarkdownFiles(fullPath, outputs)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files;
}

function isDocGroup(entry: unknown): entry is DocGroup {
  return typeof entry === "object" && entry !== null && !Array.isArray(entry);
}

/** Extracts all string document patterns/paths from flat or grouped `config.docs`. */
export function flattenDocInputs(docsInput: DocsInput): string[] {
  const entries: DocEntry[] = Array.isArray(docsInput) ? docsInput : [docsInput];
  const out: string[] = [];
  for (const entry of entries) {
    if (typeof entry === "string") {
      out.push(entry);
    } else if (isDocGroup(entry)) {
      const nested = Array.isArray(entry.docs) ? entry.docs : [entry.docs];
      for (const item of nested) {
        if (typeof item === "string") out.push(item);
      }
    }
  }
  return out;
}

interface ResolvedDocFile {
  filePath: string;
  group?: PageGroup;
}

/**
 * Expands `config.docs` (files, directories, glob patterns, or grouped sections)
 * into a deduplicated list of absolute Markdown file paths with optional group metadata.
 */
async function resolveDocFiles(
  rootDir: string,
  docsInput: DocsInput,
  outputs: string[],
  reportError: (err: CompileError) => void,
): Promise<ResolvedDocFile[]> {
  const topEntries: DocEntry[] = Array.isArray(docsInput) ? docsInput : [docsInput];
  const seen = new Set<string>();
  const resolved: ResolvedDocFile[] = [];

  const addFile = (absPath: string, group?: PageGroup) => {
    const normalized = path.normalize(absPath);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      resolved.push({ filePath: normalized, group });
    }
  };

  const expandPatterns = async (
    patterns: string[],
    group?: PageGroup,
  ) => {
    for (const entry of patterns) {
      if (GLOB_MAGIC_RE.test(entry)) {
        const matches: string[] = [];
        // Node 22 can pass just a basename to string-mode exclude, even deep in the tree.
        // Dirents retain the parent path. Some patterns bypass exclude, so check matches too.
        const exclude = (file: Dirent) => {
          const abs = path.join(file.parentPath, file.name);
          return outputs.some(dir => containsPath(dir, abs))
            || path.relative(rootDir, abs).split(path.sep).some(part => IGNORED_DIRS.has(part));
        };
        for await (const file of fs.glob(entry, { cwd: rootDir, withFileTypes: true, exclude })) {
          if (exclude(file)) continue;
          const abs = path.join(file.parentPath, file.name);
          const stat = file.isSymbolicLink() ? await fs.stat(abs).catch(() => null) : file;
          if (stat?.isFile()) matches.push(abs);
        }
        matches.sort(naturalCompare);
        if (matches.length === 0) {
          reportError({
            docId: entry,
            plugin: "compiler",
            message: `Glob pattern "${entry}" matched no files under ${rootDir}`,
          });
        }
        for (const file of matches) {
          addFile(file, group);
        }
        continue;
      }

      const abs = path.resolve(rootDir, entry);
      let stat;
      try {
        stat = await fs.stat(abs);
      } catch {
        reportError({
          docId: entry,
          plugin: "compiler",
          message: `Document path not found: "${entry}"`,
        });
        continue;
      }

      if (stat.isDirectory()) {
        const files = await collectMarkdownFiles(abs, outputs);
        if (files.length === 0) {
          reportError({
            docId: entry,
            plugin: "compiler",
            message: `Directory "${entry}" contains no .md files`,
          });
        }
        for (const file of files) {
          addFile(file, group);
        }
      } else if (stat.isFile()) {
        addFile(abs, group);
      } else {
        reportError({
          docId: entry,
          plugin: "compiler",
          message: `Unsupported document entry (not a file or directory): "${entry}"`,
        });
      }
    }
  };

  for (const entry of topEntries) {
    if (typeof entry === "string") {
      await expandPatterns([entry]);
      continue;
    }

    if (!isDocGroup(entry)) {
      reportError({
        docId: "compiler",
        plugin: "compiler",
        message: `Invalid docs entry: expected a file path string or { title, docs } group`,
      });
      continue;
    }

    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    if (!title) {
      reportError({
        docId: "compiler",
        plugin: "compiler",
        message: `Document group is missing a non-empty "title"`,
      });
      continue;
    }
    const description =
      typeof entry.description === "string" && entry.description.trim().length > 0
        ? entry.description.trim()
        : undefined;
    const nestedRaw = Array.isArray(entry.docs) ? entry.docs : [entry.docs];
    const nestedPatterns = nestedRaw.filter((d): d is string => typeof d === "string" && d.trim().length > 0);
    if (nestedPatterns.length === 0 || nestedPatterns.length !== nestedRaw.length) {
      reportError({
        docId: "compiler",
        plugin: "compiler",
        message: `Document group "${title}" must provide a non-empty string or string[] in "docs"`,
      });
      continue;
    }

    const group: PageGroup = description ? { title, description } : { title };
    await expandPatterns(nestedPatterns, group);
  }

  return resolved;
}

const EXTERNAL_URL_RE = /^https?:\/\//i;

/** Opens external HTTP(S) links in a new tab with `noopener noreferrer`. */
function rehypeExternalLinks() {
  return (tree: any) => {
    visit(tree, "element", (node: any) => {
      if (node.tagName !== "a") return;
      const href = node.properties?.href;
      if (typeof href === "string" && EXTERNAL_URL_RE.test(href)) {
        node.properties.target = "_blank";
        node.properties.rel = "noopener noreferrer";
      }
    });
  };
}

/**
 * Converts a Web-transformed mdast tree into semantic HTML + pre-rendered KaTeX math.
 */
const webHtmlCompiler = unified()
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeAutolinkHeadings, {
    behavior: "append",
    test: heading => heading.tagName !== "h1" && "data-markc-symbol" in heading.properties,
    properties: { className: ["markc-heading-link"], ariaLabel: "本节链接" },
  })
  .use(rehypeExternalLinks)
  .use(rehypeKatex)
  .use(rehypeStringify, { allowDangerousHtml: true });

interface LoadedDoc {
  ctx: DocContext;
  ast: any;
  group?: PageGroup;
}

/** Collects all directive names explicitly claimed by registered plugins. */
function buildDirectiveRegistry(plugins: DocPlugin[]) {
  const text = new Set<string>();
  const leaf = new Set<string>();
  const container = new Set<string>();

  for (const p of plugins) {
    for (const n of p.handles?.text ?? []) text.add(n);
    for (const n of p.handles?.leaf ?? []) leaf.add(n);
    for (const n of p.handles?.container ?? []) container.add(n);
  }
  return { text, leaf, container };
}

/** Reports a compile error for any unknown/typo directive (e.g. `:rfe[x]`, `:::algoritm`). */
function validateKnownDirectives(
  ctx: DocContext,
  ast: any,
  registry: ReturnType<typeof buildDirectiveRegistry>,
): void {
  const check = (
    nodeType: "textDirective" | "leafDirective" | "containerDirective",
    allowed: Set<string>,
    prefix: string,
  ) => {
    visit(ast, nodeType, (node: any) => {
      if (!allowed.has(node.name)) {
        ctx.reportError({
          docId: ctx.docId,
          plugin: "compiler",
          message: `Unknown directive "${prefix}${node.name}" (no registered plugin claims it)`,
          line: node.position?.start?.line,
        });
      }
    });
  };

  check("textDirective", registry.text, ":");
  check("leafDirective", registry.leaf, "::");
  check("containerDirective", registry.container, ":::");
}

/**
 * Two-Pass + Dual-Backend Document Compiler Driver.
 *
 * Pipeline:
 *   0. Plugin init (workspace-level resources like references.bib)
 *   1. Pass 1 (single-file Collect): parse each .md, validate docId & directives, register symbols
 *   2. Pass 2 (multi-file Linker): resolve all local & cross-doc references against SymbolTable
 *   3. Backend A (Web IR): semantic HTML + per-page symbols.json + interactive widget payloads
 *   4. Backend B (Raw Markdown): clean GFM fallback ready for Zhihu / WeChat / GitHub
 */
export async function compileProject(
  config: MarkcConfig,
  watchFile?: ProjectContext["watchFile"],
): Promise<CompileResult> {
  const errors: CompileError[] = [];
  const reportError = (err: CompileError) => errors.push(err);
  const symbols = new SymbolTable(reportError);
  const store = new Map<string, unknown>();
  const directiveRegistry = buildDirectiveRegistry(config.plugins);

  const inputs = new Set(staticDirectories(config).map(dir => dir.src));
  if (config.bib) inputs.add(path.resolve(config.rootDir, config.bib));
  const projectCtx: ProjectContext = {
    config,
    assetFiles: new Map(),
    watchFile(file) {
      inputs.add(file);
      watchFile?.(file);
    },
    symbols,
    errors,
    store,
    reportError,
  };

  // Phase 0: Workspace-level plugin initialization
  for (const plugin of config.plugins) {
    if (plugin.init) {
      await plugin.init(projectCtx);
    }
  }

  // Phase 1: Discover inputs + Single-file Parse + Directive Check + Collect
  const outputDir = path.resolve(config.rootDir, config.outDir ?? "dist");
  const docFiles = await resolveDocFiles(config.rootDir, config.docs, excludedOutputs(config.rootDir, outputDir), reportError);
  const loadedDocs: LoadedDoc[] = [];
  const seenDocIds = new Set<string>();

  for (const { filePath, group } of docFiles) {
    inputs.add(filePath);
    const docEntry = path.relative(config.rootDir, filePath) || filePath;
    const rawFile = await fs.readFile(filePath, "utf8");
    const parsed = matter(rawFile);

    const baseName = path.basename(filePath, path.extname(filePath));
    const docId =
      typeof parsed.data.id === "string" && parsed.data.id.trim().length > 0
        ? parsed.data.id.trim()
        : slugify(baseName) || baseName;

    if (!DOC_ID_RE.test(docId)) {
      reportError({
        docId,
        plugin: "compiler",
        message: `Invalid docId "${docId}" in ${docEntry} (allowed: A-Z, a-z, 0-9, _, -)`,
      });
      continue;
    }
    if (RESERVED_DOC_IDS.has(docId)) {
      reportError({
        docId,
        plugin: "compiler",
        message: `Reserved docId "${docId}" in ${docEntry} cannot be used`,
      });
      continue;
    }
    if (seenDocIds.has(docId)) {
      reportError({
        docId,
        plugin: "compiler",
        message: `Duplicate docId "${docId}" in ${docEntry}`,
      });
      continue;
    }
    seenDocIds.add(docId);

    const ast = parseMarkdown(parsed.content);
    const title =
      typeof parsed.data.title === "string" ? parsed.data.title : docId;

    const rawLayout = parsed.data.layout ?? config.site?.layout ?? "doc";
    let layout: "doc" | "slides" = "doc";
    if (rawLayout === "doc" || rawLayout === "slides") {
      layout = rawLayout;
    } else {
      reportError({
        docId,
        plugin: "compiler",
        message: `Invalid layout "${String(rawLayout)}" (expected "doc" or "slides")`,
      });
    }
    if (layout === "slides" && !config.plugins.some((p) => p.name === "slides")) {
      reportError({
        docId,
        plugin: "compiler",
        message: `Document "${docId}" uses layout "slides" but slidesPlugin() is not registered`,
      });
    }

    const docCtx: DocContext = {
      ...projectCtx,
      docId,
      filePath,
      title,
      layout,
      source: parsed.content,
      frontmatter: parsed.data,
      referencedSymbols: new Set<string>(),
      citedBibKeys: [],
      widgets: {},
      rawAssets: {},
      webOnlyAssets: new Set<string>(),
    };

    validateKnownDirectives(docCtx, ast, directiveRegistry);

    for (const plugin of config.plugins) {
      if (plugin.collect) {
        await plugin.collect(docCtx, ast);
      }
    }

    loadedDocs.push({ ctx: docCtx, ast, group });
  }

  // Phase 2: Multi-file Linker / Reference Resolution
  const documents = new Map(loadedDocs.map(({ ctx }) => [ctx.filePath, ctx.docId]));
  const fragments = new Map<string, Array<{ id: string; source: string; line?: number }>>();
  for (const { ctx, ast, group } of loadedDocs) {
    await resolveDocumentLinks(ctx, ast, documents, (target, id, line) => {
      const checks = fragments.get(target) ?? [];
      checks.push({ id, source: ctx.docId, line });
      fragments.set(target, checks);
    });
    for (const plugin of config.plugins) {
      if (plugin.resolve) {
        plugin.resolve(ctx, ast);
      }
    }
  }

  const xref: XrefManifest = {
    version: "1",
    symbols: symbols.all(),
  };

  const webOnlyAssets = new Set<string>();
  const repo = config.site?.githubRepo;
  if (repo != null && (typeof repo !== "string" || (repo.trim() && !githubRepoSlug(repo)))) {
    reportError({ docId: "compiler", plugin: "compiler", message: "site.githubRepo expects owner/repo or an HTTPS GitHub repository URL" });
  }
  if (config.site?.favicon) {
    const absFavicon = path.resolve(config.rootDir, config.site.favicon);
    if (!projectCtx.assetFiles.has(absFavicon)) webOnlyAssets.add(absFavicon);
    await resolveAssetUrl(projectCtx, absFavicon, {
      docId: "compiler", plugin: "compiler",
      message: `Configured site.favicon not found: "${config.site.favicon}"`,
    });
  }

  const conflict = await conflictingInput(outputDir, inputs);
  if (conflict) {
    reportError({ docId: "compiler", plugin: "compiler", message: `Output overlaps input "${conflict}". Choose another outDir.` });
  }

  // Stop before codegen if Pass 1 or Pass 2 reported any compile errors
  if (errors.length > 0) {
    return {
      pages: [],
      rawMarkdown: {},
      rawAssets: {},
      webOnlyAssets: [],
      xref,
      errors,
    };
  }

  // Phase 3: Dual Backends (clone AST so Web & Raw transforms stay isolated)
  const pages: WebPageIR[] = [];
  const rawMarkdown: Record<string, string> = {};
  const rawAssets: Record<string, string> = {};

  for (const { ctx, ast, group } of loadedDocs) {
    for (const p of ctx.webOnlyAssets) {
      webOnlyAssets.add(p);
    }

    // Backend A: Web IR
    const webAst = structuredClone(ast);
    emitDocumentLinks(webAst, "html");
    for (const plugin of config.plugins) {
      if (plugin.transformWeb) {
        await plugin.transformWeb(ctx, webAst);
      }
    }
    const hast = await webHtmlCompiler.run(webAst);
    const html = String(webHtmlCompiler.stringify(hast));

    // HTML anchors can also be authored directly or introduced by a plugin.
    const checks = fragments.get(ctx.docId);
    if (checks) {
      const dom = JSDOM.fragment(html);
      const anchors = new Set(Array.from(dom.querySelectorAll("[id], a[name]"))
        .flatMap(el => [el.id, el.getAttribute("name")]));
      for (const { id, source, line } of checks) {
        if (!anchors.has(id)) {
          reportError({ docId: source, plugin: "link", message: `Unknown anchor "${ctx.docId}#${id}"`, line });
        }
      }
    }

    pages.push({
      docId: ctx.docId,
      title: ctx.title,
      ...(ctx.layout === "slides" ? { layout: "slides" as const } : {}),
      ...(group ? { group } : {}),
      frontmatter: ctx.frontmatter,
      html,
      symbols: symbols.pick(ctx.referencedSymbols),
      widgets: ctx.widgets,
    });

    // Backend B: Raw Markdown
    const rawAst = structuredClone(ast);
    emitDocumentLinks(rawAst, "md");
    for (const plugin of config.plugins) {
      if (plugin.transformRaw) {
        plugin.transformRaw(ctx, rawAst);
      }
    }
    rawMarkdown[ctx.docId] = emitRawMarkdown(rawAst);
    for (const [asset, contents] of Object.entries(ctx.rawAssets)) {
      if (Object.hasOwn(rawAssets, asset)) {
        reportError({ docId: ctx.docId, plugin: "compiler", message: `Duplicate exported asset "${asset}"` });
      }
      rawAssets[asset] = contents;
    }
  }

  return {
    pages,
    rawMarkdown,
    rawAssets,
    webOnlyAssets: [...webOnlyAssets],
    assetFiles: Object.fromEntries(projectCtx.assetFiles),
    xref,
    errors,
  };
}

/**
 * Copies configured static asset directories (e.g. `assets/`) into `targetDir`,
 * preserving their path relative to `config.rootDir` (or basename if outside rootDir).
 */
export async function copyStaticAssets(
  config: MarkcConfig | undefined,
  targetDir: string,
  options?: { exclude?: (absPath: string) => boolean; files?: Record<string, string> },
): Promise<void> {
  for (const [src, dest] of Object.entries(options?.files ?? {})) {
    if (options?.exclude?.(src) || (config && configuredAssetPath(config, src))) continue;
    const target = path.join(targetDir, dest);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(src, target);
  }
  if (!config?.assets) return;
  for (const { src: absSrc, dest: targetSub } of staticDirectories(config)) {
    let stat;
    try {
      stat = await fs.stat(absSrc);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;

    const dest = path.join(targetDir, targetSub);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.cp(absSrc, dest, {
      recursive: true,
      filter: options?.exclude
        ? (src) => !options.exclude!(path.resolve(src))
        : undefined,
    });
  }
}

/** Writes Layer 1 build artifacts (`ir/` + `raw/`) to disk. */
export async function writeLayer1Outputs(
  outDir: string,
  result: CompileResult,
  config?: MarkcConfig,
): Promise<void> {
  const irDir = path.join(outDir, "ir");
  const rawDir = path.join(outDir, "raw");
  await prepareOutput(irDir);
  await prepareOutput(rawDir);

  const webOnly = new Set(result.webOnlyAssets);
  await copyStaticAssets(config, rawDir, {
    files: result.assetFiles,
    exclude: webOnly.size > 0 ? (abs) => webOnly.has(abs) : undefined,
  });

  await fs.writeFile(
    path.join(irDir, "xref.json"),
    JSON.stringify(result.xref, null, 2),
    "utf8",
  );

  for (const page of result.pages) {
    await fs.writeFile(
      path.join(irDir, `${page.docId}.json`),
      JSON.stringify(page, null, 2),
      "utf8",
    );
  }

  for (const [docId, md] of Object.entries(result.rawMarkdown)) {
    await fs.writeFile(path.join(rawDir, `${docId}.md`), md, "utf8");
  }

  for (const [relAssetPath, content] of Object.entries(result.rawAssets)) {
    const dest = path.join(rawDir, relAssetPath);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content, { encoding: "utf8", flag: "wx" });
  }
}
