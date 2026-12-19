import { CONTINUE, visit } from "unist-util-visit";

import {
  escapeHtml,
  extractText,
  renderInlineMathHtml,
} from "../core/parser.js";
import { rawAnchor } from "../core/raw-emitter.js";
import type { DocContext, DocPlugin } from "../core/types.js";

function extractMathAwareText(node: any): string {
  if (!node) return "";
  if (node.type === "inlineMath") return `$${node.value ?? ""}$`;
  if (typeof node.value === "string") return node.value;
  if (Array.isArray(node.children)) {
    return node.children.map(extractMathAwareText).join("");
  }
  return "";
}

interface CalloutDef {
  label: string;
  /** Crisp 15x15 Lucide-style stroke SVG icon (inherits `currentColor`). */
  iconSvg: string;
}

const SVG_ATTRS =
  'class="markc-callout-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const CALLOUT_DEFS: Record<string, CalloutDef> = {
  insight: {
    label: "Insight",
    // Lightbulb
    iconSvg: `<svg ${SVG_ATTRS}><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>`,
  },
  note: {
    label: "Note",
    // Info circle
    iconSvg: `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`,
  },
  tip: {
    label: "Tip",
    // Zap / tuning tip
    iconSvg: `<svg ${SVG_ATTRS}><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>`,
  },
  important: {
    label: "Important",
    // Bookmark / key constraint
    iconSvg: `<svg ${SVG_ATTRS}><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>`,
  },
  warning: {
    label: "Warning",
    // Alert triangle
    iconSvg: `<svg ${SVG_ATTRS}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`,
  },
  caution: {
    label: "Caution",
    // Octagon alert (precision overflow / OOM / divergence hazard)
    iconSvg: `<svg ${SVG_ATTRS}><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>`,
  },
  question: {
    label: "Question",
    // Help circle (thought experiment / reader prompt)
    iconSvg: `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>`,
  },
  hardware: {
    label: "Hardware",
    // GPU / chip die (SM limits, SRAM capacity, bandwidth specs)
    iconSvg: `<svg ${SVG_ATTRS}><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/></svg>`,
  },
  construction: {
    label: "Under Construction",
    // Striped construction barrier (WIP / draft chapter)
    iconSvg: `<svg ${SVG_ATTRS}><rect x="2" y="6" width="20" height="8" rx="1"/><path d="M17 14v7M7 14v7M17 3v3M7 3v3M10 14 2.3 6.3M14 6l7.7 7.7M8 6l8 8"/></svg>`,
  },
};

// Convenient aliases (`:::danger` -> caution, `:::perf` -> hardware, `:::wip` -> construction)
const CALLOUT_ALIASES: Record<string, string> = {
  danger: "caution",
  bug: "caution",
  perf: "hardware",
  wip: "construction",
  "under-construction": "construction",
  draft: "construction",
};

function resolveCalloutKind(name: string): string | undefined {
  if (name in CALLOUT_DEFS) return name;
  return CALLOUT_ALIASES[name];
}

/**
 * Rich Editorial Callout block plugin:
 *   `:::insight`, `:::note`, `:::tip`, `:::important`,
 *   `:::warning`, `:::caution` (`:::danger`), `:::question`, `:::hardware` (`:::perf`).
 */
export function calloutPlugin(): DocPlugin {
  const allDirectiveNames = [
    ...Object.keys(CALLOUT_DEFS),
    ...Object.keys(CALLOUT_ALIASES),
  ];

  return {
    name: "callout",
    handles: { container: allDirectiveNames },

    collect(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any) => {
        const canonical = resolveCalloutKind(node.name);
        if (!canonical) return;
        const def = CALLOUT_DEFS[canonical];

        let customTitle = "";
        if (node.children?.[0]?.data?.directiveLabel) {
          customTitle = extractMathAwareText(node.children[0]).trim();
        }
        const title = customTitle || def.label;
        const localId: string | undefined = node.attributes?.id;

        node.data = {
          ...node.data,
          calloutCanonical: canonical,
          calloutKindLabel: def.label,
          calloutCustomTitle: customTitle,
          calloutTitle: title,
          calloutId: localId,
        };

        if (localId) {
          const bodyNodes = node.children.filter(
            (c: any) => !c.data?.directiveLabel,
          );
          const rawSummary = bodyNodes.map(extractText).join(" ").trim();
          const summary = [...rawSummary].slice(0, 180).join("");
          ctx.symbols.register(
            {
              id: `${ctx.docId}#${localId}`,
              docId: ctx.docId,
              localId,
              kind: "callout",
              title,
              summary,
              previewHtml: [
                `<div class="markc-card-kicker">${escapeHtml(def.label)}</div>`,
                `<div class="markc-card-title">${renderInlineMathHtml(title)}</div>`,
                `<p class="markc-card-body">${renderInlineMathHtml(summary)}</p>`,
              ].join(""),
              url: `${ctx.docId}.html#${localId}`,
            },
            node.position?.start?.line,
          );
        }
      });
    },

    transformWeb(ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any) => {
        const canonical =
          node.data?.calloutCanonical ?? resolveCalloutKind(node.name);
        if (!canonical) return;
        const def = CALLOUT_DEFS[canonical];

        const kindLabel: string = node.data?.calloutKindLabel ?? def.label;
        const customTitle: string = node.data?.calloutCustomTitle ?? "";
        const localId: string | undefined = node.data?.calloutId;

        const body = (node.children ?? []).filter(
          (c: any) => !c.data?.directiveLabel,
        );

        if (customTitle) {
          node.children = [
            {
              type: "html",
              value: `<div class="markc-callout-header"><span class="markc-callout-badge">${def.iconSvg}</span><span class="markc-callout-title">${renderInlineMathHtml(customTitle)}</span></div>`,
            },
            ...body,
          ];
        } else {
          node.children = [
            {
              type: "html",
              value: `<div class="markc-callout-header"><span class="markc-callout-badge">${def.iconSvg}</span></div>`,
            },
            ...body,
          ];
        }

        node.data = {
          ...node.data,
          hName: "aside",
          hProperties: {
            className: ["markc-callout"],
            "data-kind": canonical,
            ...(localId
              ? { id: localId, "data-markc-symbol": `${ctx.docId}#${localId}` }
              : {}),
          },
        };
      });
    },

    transformRaw(_ctx: DocContext, ast: any) {
      visit(ast, "containerDirective", (node: any, index, parent) => {
        const canonical =
          node.data?.calloutCanonical ?? resolveCalloutKind(node.name);
        if (!canonical || !parent || typeof index !== "number") {
          return;
        }
        const def = CALLOUT_DEFS[canonical];
        const label = node.children.find((child: any) => child.data?.directiveLabel);
        const heading = [{ type: "text", value: def.label }];
        if (label?.children?.length) {
          heading.push({ type: "text", value: " · " }, ...label.children);
        }

        const body = (node.children ?? []).filter(
          (c: any) => !c.data?.directiveLabel,
        );

        parent.children[index] = {
          type: "blockquote",
          children: [
            ...(node.data?.calloutId ? [rawAnchor(node.data.calloutId)] : []),
            {
              type: "paragraph",
              children: [
                {
                  type: "strong",
                  children: heading,
                },
              ],
            },
            ...body,
          ],
        };
        return [CONTINUE, index];
      });
    },
  };
}
