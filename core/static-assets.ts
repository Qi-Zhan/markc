import path from "node:path";
import type { MarkcConfig } from "./types.js";

/** Source and export locations, shared by the file copier and document linker. */
export function staticDirectories(config: MarkcConfig) {
  const entries = config.assets ? [config.assets].flat() : [];
  return entries.map(entry => {
    const src = path.resolve(config.rootDir, entry);
    const rel = path.relative(config.rootDir, src);
    const outside = rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
    return { src, dest: !rel || outside ? path.basename(src) : rel };
  });
}
