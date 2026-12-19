import type { DocPlugin } from "../core/types.js";
import {
  algorithmPlugin,
  type AlgorithmPluginOptions,
  type AlgorithmRawFormat,
} from "./algorithm.js";
import { bibPlugin } from "./bib.js";
import { calloutPlugin } from "./callout.js";
import { chartPlugin } from "./chart/index.js";
import { codeRefPlugin } from "./code-ref.js";
import { columnsPlugin } from "./columns.js";
import { diagramPlugin } from "./diagram.js";
import { fencedCodePlugin } from "./fenced-code.js";
import { foldPlugin } from "./fold.js";
import { headingsPlugin } from "./headings.js";
import { refPlugin } from "./ref.js";
import { slidesPlugin } from "./slides.js";
import { tocPlugin } from "./toc.js";
import { widgetPlugin } from "./widget.js";

/** Default plugin bundle registered in recommended order. */
export function defaultPlugins(): DocPlugin[] {
  return [
    headingsPlugin(),
    tocPlugin({ minDepth: 2, maxDepth: 3 }),
    calloutPlugin(),
    foldPlugin(),
    columnsPlugin(),
    bibPlugin(),
    codeRefPlugin(),
    diagramPlugin(),
    widgetPlugin(),
    algorithmPlugin(),
    chartPlugin(),
    fencedCodePlugin(),
    refPlugin(),
    slidesPlugin(),
  ];
}

export {
  algorithmPlugin,
  type AlgorithmPluginOptions,
  type AlgorithmRawFormat,
  bibPlugin,
  calloutPlugin,
  chartPlugin,
  codeRefPlugin,
  columnsPlugin,
  diagramPlugin,
  fencedCodePlugin,
  foldPlugin,
  headingsPlugin,
  refPlugin,
  slidesPlugin,
  tocPlugin,
  widgetPlugin,
};
