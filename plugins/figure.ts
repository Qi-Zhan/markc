import path from "node:path";
import { escapeHtml } from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext } from "../core/types.js";

interface Figure {
  id: string;
  title: string;
  alt?: string;
  src: string;
  figureType: "diagram" | "widget";
  fallback?: string;
}

export function registerFigure(ctx: DocContext, figure: Figure, line?: number) {
  const { id, title, alt, src, figureType, fallback } = figure;
  if (!id) return;
  const image = figureType === "diagram" ? src : fallback;
  const label = title || alt || path.basename(src, path.extname(src));
  const heading = title || alt || (!image ? label : "");
  const previewHtml =
    (heading ? `<div class="markc-card-title">${escapeHtml(heading)}</div>` : "") +
    (image
      ? `<div class="markc-card-figure"><img src="${escapeHtml(image)}" alt="${escapeHtml(alt || label)}" /></div>`
      : "");
  ctx.symbols.register({
    id: `${ctx.docId}#${id}`,
    docId: ctx.docId,
    localId: id,
    kind: "figure",
    title: label,
    summary: heading || image || src,
    previewHtml,
    url: `${ctx.docId}.html#${id}`,
    meta: { src, figureType, fallback },
  }, line);
}

// Keep a real destination even for a web-only widget with no static image.
export function rawFigure(id: string, image: string, alt: string) {
  const nodes: object[] = id ? [rawAnchor(id)] : [];
  if (image) {
    nodes.push({
      type: "paragraph",
      children: [{ type: "image", url: image, alt: alt || path.parse(image).name }],
    });
  } else if (id) {
    nodes.push({ type: "paragraph", children: [{ type: "text", value: alt || id }] });
  }
  return nodes;
}
