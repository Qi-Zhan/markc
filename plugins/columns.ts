import type { DocContext, DocPlugin } from "../core/types.js";
import { isReferencesNode, isSlideSeparator } from "./slides.js";

function parseRatioTemplate(ratio: unknown, colCount: number): string {
  if (typeof ratio === "string" && ratio.trim().length > 0) {
    const parts = ratio
      .split(/[:/\s,]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (parts.length === colCount) {
      return parts.map((n) => `minmax(0, ${n}fr)`).join(" ");
    }
  }
  return `repeat(${Math.max(1, colCount)}, minmax(0, 1fr))`;
}

function sanitizeClassList(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw
    .split(/\s+/)
    .map((c) => c.trim())
    .filter((c) => /^[A-Za-z0-9_-]+$/.test(c));
}

const markers = ["columns", "col", "endcolumns"];

function isLeaf(node: any, name: string): boolean {
  return node?.type === "leafDirective" && node.name === name;
}

interface Column {
  classes: string[];
  nodes: any[];
}

interface Group {
  start: any;
  columns: Column[];
}

function renderGroup({ start, columns }: Group) {
  const attrs = start.attributes ?? {};
  const template = parseRatioTemplate(attrs.ratio, columns.length);
  const gap = attrs.gap?.trim();
  const gapStyle = gap && /^\d*\.?\d+(px|rem|em|%)$/.test(gap) ? `;--markc-col-gap:${gap}` : "";
  return {
    type: "markcColumns",
    data: {
      hName: "div",
      hProperties: {
        className: ["markc-columns", ...sanitizeClassList(attrs.class)],
        style: `grid-template-columns:${template}${gapStyle}`,
      },
    },
    children: columns.map(({ classes, nodes }) => ({
      type: "markcCol",
      data: { hName: "div", hProperties: { className: ["markc-col", ...classes] } },
      children: nodes,
    })),
  };
}

/** Normalize slide shorthand to a virtual opener, keeping page controls and the H2 outside. */
function withImplicitOpener(nodes: any[]): any[] {
  const divider = nodes.find(node => isLeaf(node, "col") || isLeaf(node, "endcolumns"));
  if (!isLeaf(divider, "col") || nodes.some(node => isLeaf(node, "columns"))) return nodes;

  let index = 0;
  while (isLeaf(nodes[index], "slide")) index++;
  if (nodes[index]?.type === "heading" && nodes[index].depth === 2) index++;
  while (isLeaf(nodes[index], "slide")) index++;

  const { ratio, gap } = divider.attributes ?? {};
  const opener = {
    type: "leafDirective", name: "columns", attributes: { ratio, gap }, position: divider.position,
  };
  return [...nodes.slice(0, index), opener, ...nodes.slice(index)];
}

/** Share the grammar across validation and Web emission. Only rewrite the Web clone. */
function processColumns(ctx: DocContext, ast: any, phase: "collect" | "web") {
  function error(node: any, message: string) {
    ctx.reportError({ docId: ctx.docId, plugin: "columns", line: node.position?.start?.line, message });
  }

  function groupBlocks(nodes: any[], insideGroup: boolean): any[] {
    const output: any[] = [];
    let group: Group | undefined;

    function close() {
      if (!group) return;
      if (group.columns.every(col => col.nodes.length === 0)) {
        error(group.start, "Empty ::columns block");
      } else if (phase === "web") {
        output.push(renderGroup(group));
      }
      group = undefined;
    }

    for (const node of nodes) {
      if (isLeaf(node, "columns")) {
        if (group || insideGroup) {
          error(node, "Nested ::columns is not supported");
          return nodes;
        }
        group = { start: node, columns: [] };
      } else if (isLeaf(node, "col")) {
        if (!group) {
          error(node, "::col must appear inside a ::columns ... ::endcolumns block");
          continue;
        }
        group.columns.push({ classes: sanitizeClassList(node.attributes?.class), nodes: [] });
      } else if (isLeaf(node, "endcolumns")) {
        if (!group) {
          error(node, "Unexpected ::endcolumns without matching ::columns");
          continue;
        }
        close();
      } else {
        if (node.children?.length) {
          const children = groupBlocks(node.children, insideGroup || !!group);
          if (phase === "web") node.children = children;
        }
        if (group) {
          // Create the first column lazily so a leading ::col can supply its class.
          if (!group.columns.length) group.columns.push({ classes: [], nodes: [] });
          group.columns.at(-1)!.nodes.push(node);
        } else {
          output.push(node);
        }
      }
    }

    if (group && ctx.layout !== "slides") {
      error(group.start, "Unclosed ::columns block (add ::endcolumns to close it)");
    } else {
      close();
    }
    return output;
  }

  const nodes = ast.children;
  if (ctx.layout !== "slides") {
    const output = groupBlocks(nodes, false);
    if (phase === "web") ast.children = output;
    return;
  }

  // Only top-level slide boundaries can close a page. Preserve them for slidesPlugin.
  const output: any[] = [];
  let start = 0;
  for (let i = 0; i <= nodes.length; i++) {
    const node = nodes[i];
    if (node && !isSlideSeparator(ctx, node) && !isReferencesNode(node)) continue;
    const page = withImplicitOpener(nodes.slice(start, i));
    output.push(...groupBlocks(page, false));
    if (node) output.push(node);
    start = i + 1;
  }
  if (phase === "web") ast.children = output;
}

function stripMarkers(node: any) {
  if (!node.children?.length) return;
  node.children = node.children.filter((child: any) => {
    if (child.type === "leafDirective" && markers.includes(child.name)) return false;
    stripMarkers(child);
    return true;
  });
}

export function columnsPlugin(): DocPlugin {
  return {
    name: "columns",
    handles: { leaf: markers },
    collect(ctx, ast) {
      processColumns(ctx, ast, "collect");
    },
    transformWeb(ctx, ast) {
      processColumns(ctx, ast, "web");
    },
    transformRaw(_ctx, ast) {
      stripMarkers(ast);
    },
  };
}
