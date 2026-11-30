import fs from "node:fs/promises";
import path from "node:path";
import { visit } from "unist-util-visit";

import { staticDirectories } from "./static-assets.js";
import type { DocContext } from "./types.js";

interface DocumentLink {
  docId: string;
  query: string;
  fragment: string;
  rawFragment: string;
}

/** Resolve chapter filenames before either backend flattens them to document IDs. */
export async function resolveDocumentLinks(
  ctx: DocContext,
  ast: any,
  documents: Map<string, string>,
  checkFragment: (targetDoc: string, id: string, line?: number) => void,
): Promise<void> {
  const nodes: any[] = [];
  visit(ast, ["link", "definition"], (node: any) => { nodes.push(node); });
  for (const node of nodes) {
    const url: string = node.url;
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(url)) continue;
    const [, pathname, query = "", fragment = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url)!;
    if (!pathname.toLowerCase().endsWith(".md")) continue;

    let sourcePath: string;
    let id: string;
    try {
      sourcePath = path.resolve(path.dirname(ctx.filePath), decodeURIComponent(pathname));
      id = decodeURIComponent(fragment.slice(1));
    } catch {
      ctx.reportError({ docId: ctx.docId, plugin: "link", message: `Invalid chapter URL "${url}"`, line: node.position?.start?.line });
      continue;
    }

    const docId = documents.get(sourcePath);
    if (!docId) {
      // A downloadable Markdown asset keeps its filename in both outputs.
      const dir = staticDirectories(ctx.config).find(({ src }) => sourcePath.startsWith(src + path.sep));
      if (dir && (await fs.stat(sourcePath).catch(() => null))?.isFile()) {
        const rel = path.join(dir.dest, path.relative(dir.src, sourcePath));
        node.url = rel.split(path.sep).map(encodeURIComponent).join("/") + query + fragment;
        continue;
      }
      ctx.reportError({ docId: ctx.docId, plugin: "link", message: `Unknown chapter "${pathname}"`, line: node.position?.start?.line });
      continue;
    }
    const symbol = ctx.symbols.get(`${docId}#${id}`);
    if (id && !symbol) checkFragment(docId, id, node.position?.start?.line);
    const rawFragment = symbol?.meta?.rawAnchor
      ? "#" + encodeURIComponent(String(symbol.meta.rawAnchor))
      : fragment;
    const link: DocumentLink = { docId, query, fragment, rawFragment };
    node.data = { ...node.data, documentLink: link };
  }
}

export function emitDocumentLinks(ast: any, format: "html" | "md"): void {
  visit(ast, ["link", "definition"], (node: any) => {
    const link: DocumentLink | undefined = node.data?.documentLink;
    if (link) {
      const hash = format === "md" ? link.rawFragment : link.fragment;
      node.url = `${link.docId}.${format}${link.query}${hash}`;
    }
  });
}
