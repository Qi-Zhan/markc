import path from "node:path";
import { visit } from "unist-util-visit";

import { escapeHtml, extractText, renderInlineMathHtml } from "../core/parser.js";
import { resolveAssetUrl } from "../core/static-assets.js";
import type { DocContext, DocPlugin } from "../core/types.js";

export type SlideLayoutKind = "cover" | "section" | "content" | "center" | "references";

export interface SlideAffiliation {
  name: string;
  url?: string;
  logo?: string;
  resolvedLogoUrl?: string;
}

export interface SlideAuthor {
  name: string;
  url?: string;
}

export interface SlidesWidgetPayload {
  count: number;
  titles: string[];
  hasNotes: boolean;
}

const VALID_SLIDE_LAYOUTS = new Set<SlideLayoutKind>([
  "cover",
  "section",
  "content",
  "center",
  "references",
]);

function hElement(
  tagName: string,
  properties: Record<string, unknown>,
  children: any[],
) {
  return {
    type: `markc_${tagName}`,
    data: { hName: tagName, hProperties: properties },
    children,
  };
}

function sanitizeClassList(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw
    .split(/\s+/)
    .map((c) => c.trim())
    .filter((c) => /^[A-Za-z0-9_-]+$/.test(c));
}

export function isSlideSeparator(ctx: DocContext, node: any): boolean {
  if (node?.type !== "thematicBreak") return false;
  if (typeof ctx.source !== "string") return false;
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== "number" || typeof end !== "number" || start < 0 || end > ctx.source.length) {
    return false;
  }
  const raw = ctx.source.slice(start, end).trim();
  // Only `---` splits slides; `***`, `___`, or `-----` remain in-slide horizontal rules.
  return raw === "---";
}

export function isReferencesNode(node: any): boolean {
  return node?.data?.markcRole === "references";
}

function parseAuthor(raw: unknown): SlideAuthor | undefined {
  if (typeof raw === "string" && raw.trim()) {
    return { name: raw.trim() };
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.name === "string" && obj.name.trim()) {
      return {
        name: obj.name.trim(),
        url: typeof obj.url === "string" && obj.url.trim() ? obj.url.trim() : undefined,
      };
    }
  }
  return undefined;
}

function parseAffiliations(raw: unknown): SlideAffiliation[] {
  if (!Array.isArray(raw)) return [];
  const out: SlideAffiliation[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push({ name: item.trim() });
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      const logo = typeof obj.logo === "string" && obj.logo.trim() ? obj.logo.trim() : undefined;
      const url = typeof obj.url === "string" && obj.url.trim() ? obj.url.trim() : undefined;
      if (name || logo) {
        out.push({ name, logo, url });
      }
    }
  }
  return out;
}

function renderCoverMetaHtml(
  frontmatter: Record<string, unknown>,
  affiliations: SlideAffiliation[],
): string {
  const parts: string[] = [];
  const subtitle =
    typeof frontmatter.subtitle === "string" && frontmatter.subtitle.trim()
      ? frontmatter.subtitle.trim()
      : undefined;
  const author = parseAuthor(frontmatter.author);
  const date =
    typeof frontmatter.date === "string" && frontmatter.date.trim()
      ? frontmatter.date.trim()
      : frontmatter.date instanceof Date
        ? frontmatter.date.toISOString().slice(0, 10)
        : undefined;

  if (subtitle) {
    parts.push(`<p class="markc-slide-subtitle">${renderInlineMathHtml(subtitle)}</p>`);
  }

  if (author || date) {
    const metaBits: string[] = [];
    if (author) {
      const nameHtml = author.url
        ? `<a href="${escapeHtml(author.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(author.name)}</a>`
        : escapeHtml(author.name);
      metaBits.push(`<span class="markc-slide-author">${nameHtml}</span>`);
    }
    if (date) {
      metaBits.push(`<span class="markc-slide-date">${escapeHtml(date)}</span>`);
    }
    parts.push(
      `<div class="markc-slide-byline">${metaBits.join('<span class="markc-slide-sep" aria-hidden="true">·</span>')}</div>`,
    );
  }

  if (affiliations.length > 0) {
    const items = affiliations
      .map((aff) => {
        const logoHtml = aff.resolvedLogoUrl
          ? `<img class="markc-slide-aff-logo" src="${escapeHtml(aff.resolvedLogoUrl)}" alt="${escapeHtml(aff.name)}" />`
          : "";
        const labelHtml = aff.name
          ? `<span class="markc-slide-aff-name">${escapeHtml(aff.name)}</span>`
          : "";
        const inner = `${logoHtml}${labelHtml}`;
        return aff.url
          ? `<a class="markc-slide-aff" href="${escapeHtml(aff.url)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
          : `<span class="markc-slide-aff">${inner}</span>`;
      })
      .join("");
    parts.push(`<div class="markc-slide-affiliations">${items}</div>`);
  }

  if (parts.length === 0) return "";
  return `<div class="markc-slide-cover-meta">${parts.join("")}</div>`;
}

interface SlideDirectives {
  layout?: SlideLayoutKind;
  classes: string[];
  notes: any[];
}

/** Page-level controls apply to the whole slide, even when written in a column. */
function extractSlideDirectives(nodes: any[], slide: SlideDirectives): any[] {
  return nodes.filter(node => {
    if (node.type === "leafDirective" && node.name === "slide") {
      const attrs = node.attributes ?? {};
      if (attrs.layout) slide.layout = attrs.layout;
      slide.classes.push(...sanitizeClassList(attrs.class));
      return false;
    }
    if (node.type === "containerDirective" && node.name === "notes") {
      slide.notes.push(...node.children);
      return false;
    }
    if (Array.isArray(node.children)) {
      node.children = extractSlideDirectives(node.children, slide);
    }
    return true;
  });
}

/** Preserve nested pause boundaries. The player orders the resulting steps in DOM order. */
function wrapPauseSteps(nodes: any[]): any[] {
  const groups: any[][] = [[]];
  for (const node of nodes) {
    if (node.type === "leafDirective" && node.name === "pause") {
      groups.push([]);
      continue;
    }
    if (Array.isArray(node.children)) {
      node.children = wrapPauseSteps(node.children);
    }
    groups[groups.length - 1].push(node);
  }

  const [initial, ...steps] = groups;
  for (const group of steps) {
    if (group.length) initial.push(hElement("div", { className: ["markc-step"] }, group));
  }
  return initial;
}

/** Recursively removes `::pause` / `::slide` and converts `:::notes` into blockquotes for Raw Markdown. */
function transformSlideDirectivesRaw(node: any, isZh: boolean): void {
  if (!Array.isArray(node?.children)) return;

  for (const child of node.children) {
    transformSlideDirectivesRaw(child, isZh);
  }

  const nextChildren: any[] = [];
  for (const child of node.children) {
    if (child.type === "containerDirective" && child.name === "notes") {
      const label = isZh ? "讲稿备注" : "Speaker Notes";
      const body = child.children ?? [];
      if (body.length > 0) {
        nextChildren.push({
          type: "blockquote",
          children: [
            {
              type: "paragraph",
              children: [{ type: "strong", children: [{ type: "text", value: label }] }],
            },
            ...body,
          ],
        });
      }
      continue;
    }

    if (
      child.type === "leafDirective" &&
      (child.name === "pause" || child.name === "slide")
    ) {
      continue;
    }

    nextChildren.push(child);
  }

  node.children = nextChildren;
}

/**
 * Slides plugin (`layout: slides`).
 *
 * Consumes `ctx.layout` resolved by `core/compiler.ts` and runs last in `defaultPlugins()`
 * so every other plugin (`columns`, `code-ref`, `algorithm`, `chart`, `diagram`, `bib`, `ref`)
 * finishes transforming its subtrees first.
 */
export function slidesPlugin(): DocPlugin {
  return {
    name: "slides",
    handles: {
      leaf: ["pause", "slide"],
      container: ["notes"],
    },

    async collect(ctx: DocContext, ast: any) {
      visit(ast, "leafDirective", (node: any) => {
        if (node.name !== "slide") return;
        const layout = node.attributes?.layout;
        if (typeof layout === "string" && !VALID_SLIDE_LAYOUTS.has(layout as SlideLayoutKind)) {
          ctx.reportError({
            docId: ctx.docId,
            plugin: "slides",
            message: `Invalid ::slide layout "${layout}" (expected cover, section, content, center, or references)`,
            line: node.position?.start?.line,
          });
        }
      });

      if (ctx.layout !== "slides") return;

      const affiliations = parseAffiliations(ctx.frontmatter.affiliations);
      const docDir = path.dirname(ctx.filePath);
      for (const aff of affiliations) {
        if (!aff.logo) continue;
        if (/^https?:\/\//i.test(aff.logo)) {
          aff.resolvedLogoUrl = aff.logo;
          continue;
        }
        const abs = path.resolve(docDir, aff.logo);
        const resolved = await resolveAssetUrl(ctx, abs, {
          docId: ctx.docId,
          plugin: "slides",
          message: `Affiliation logo not found: "${aff.logo}"`,
        });
        if (resolved) aff.resolvedLogoUrl = resolved;
      }
      ctx.store.set(`slides:affiliations:${ctx.docId}`, affiliations);
    },

    transformWeb(ctx: DocContext, ast: any) {
      if (ctx.layout !== "slides") {
        visit(ast, (node: any) => {
          if (!Array.isArray(node.children)) return;
          node.children = node.children.filter(
            (c: any) =>
              !(
                (c.type === "containerDirective" && c.name === "notes") ||
                (c.type === "leafDirective" && (c.name === "pause" || c.name === "slide"))
              ),
          );
        });
        return;
      }

      const bodyNodes = [...(ast.children ?? [])];
      let trailingRefsNode: any | undefined;
      if (bodyNodes.length > 0 && isReferencesNode(bodyNodes[bodyNodes.length - 1])) {
        trailingRefsNode = bodyNodes.pop();
      }

      const rawSlides: any[][] = [[]];
      for (const node of bodyNodes) {
        if (isSlideSeparator(ctx, node)) {
          rawSlides.push([]);
        } else {
          rawSlides[rawSlides.length - 1]!.push(node);
        }
      }

      const slides = rawSlides.filter((chunk) => chunk.length > 0);
      if (slides.length === 0) {
        slides.push([]);
      }

      const affiliations =
        (ctx.store.get(`slides:affiliations:${ctx.docId}`) as SlideAffiliation[] | undefined) ?? [];
      const coverMetaHtml = renderCoverMetaHtml(ctx.frontmatter, affiliations);
      const isZh = (ctx.config.site?.lang?.toLowerCase() ?? "zh-CN").startsWith("zh");

      const outputSlides: any[] = [];
      const slideTitles: string[] = [];
      let hasAnyNotes = false;

      slides.forEach((chunk, slideIdx) => {
        const directives: SlideDirectives = { classes: [], notes: [] };
        const contentNodes = extractSlideDirectives(chunk, directives);
        const { layout: explicitLayout, classes: extraClasses, notes: notesNodes } = directives;

        const firstHeading = contentNodes.find((n) => n.type === "heading");
        const hasH1 = contentNodes.some((n) => n.type === "heading" && n.depth === 1);
        const hasH2 = contentNodes.some((n) => n.type === "heading" && n.depth === 2);

        let kind: SlideLayoutKind;
        if (explicitLayout) {
          kind = explicitLayout;
        } else if (hasH1 && !hasH2) {
          kind = slideIdx === 0 && (coverMetaHtml.length > 0 || slides.length > 1) ? "cover" : "section";
        } else {
          kind = "content";
        }

        const title = firstHeading
          ? extractText(firstHeading).trim()
          : slideIdx === 0
            ? ctx.title
            : `Slide ${slideIdx + 1}`;
        slideTitles.push(title);

        const innerChildren: any[] = [];

        if (kind === "content" && contentNodes[0]?.type === "heading" && contentNodes[0].depth === 2) {
          const [headNode, ...restNodes] = contentNodes;
          innerChildren.push(hElement("header", { className: ["markc-slide-head"] }, [headNode]));
          innerChildren.push(
            hElement("div", { className: ["markc-slide-body"] }, wrapPauseSteps(restNodes)),
          );
        } else {
          const bodyChildren = wrapPauseSteps(contentNodes);
          if (kind === "cover" && slideIdx === 0 && coverMetaHtml) {
            bodyChildren.push({ type: "html", value: coverMetaHtml });
          }
          innerChildren.push(hElement("div", { className: ["markc-slide-body"] }, bodyChildren));
        }

        if (notesNodes.length > 0) {
          hasAnyNotes = true;
          innerChildren.push(
            hElement("aside", { className: ["markc-slide-notes"], hidden: true }, notesNodes),
          );
        }

        outputSlides.push(
          hElement(
            "section",
            {
              className: ["markc-slide", `is-${kind}`, ...extraClasses],
              "data-slide-index": String(slideIdx),
              "data-slide-title": title,
            },
            [hElement("div", { className: ["markc-slide-inner"] }, innerChildren)],
          ),
        );
      });

      if (trailingRefsNode) {
        const refTitle =
          typeof trailingRefsNode.data?.title === "string"
            ? trailingRefsNode.data.title
            : isZh
              ? "参考文献"
              : "References";
        const refIdx = slideTitles.length;
        slideTitles.push(refTitle);
        outputSlides.push(
          hElement(
            "section",
            {
              className: ["markc-slide", "is-content", "is-references"],
              "data-slide-index": String(refIdx),
              "data-slide-title": refTitle,
            },
            [
              hElement("div", { className: ["markc-slide-inner"] }, [
                hElement("header", { className: ["markc-slide-head"] }, [
                  { type: "heading", depth: 2, children: [{ type: "text", value: refTitle }] },
                ]),
                hElement("div", { className: ["markc-slide-body"] }, [trailingRefsNode]),
              ]),
            ],
          ),
        );
      }

      ast.children = outputSlides;
      ctx.widgets["slides"] = {
        count: slideTitles.length,
        titles: slideTitles,
        hasNotes: hasAnyNotes,
      } satisfies SlidesWidgetPayload;
    },

    transformRaw(ctx: DocContext, ast: any) {
      const isZh = (ctx.config.site?.lang?.toLowerCase() ?? "en").startsWith("zh");
      transformSlideDirectivesRaw(ast, isZh);
    },
  };
}
