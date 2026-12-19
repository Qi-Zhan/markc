import fs from "node:fs/promises";
import path from "node:path";
import { lookup } from "mrmime";

import { containsPath } from "./output.js";
import type { CompileError, MarkcConfig, ProjectContext } from "./types.js";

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

export function configuredAssetPath(config: MarkcConfig, file: string) {
  const dir = staticDirectories(config).find(({ src }) => containsPath(src, file));
  if (dir) return path.join(dir.dest, path.relative(dir.src, file));
}

export function assetUrl(dest: string) {
  return dest.split(path.sep).map(encodeURIComponent).join("/");
}

/** Use the same destination for the emitted URL and the file copied into each backend. */
export async function resolveAssetUrl(
  ctx: ProjectContext,
  file: string,
  diagnostic: CompileError,
  kind: "image" | "script" = "image",
): Promise<string | undefined> {
  ctx.watchFile?.(file);
  const configured = configuredAssetPath(ctx.config, file);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) {
    ctx.reportError(diagnostic);
    return;
  }
  const root = ctx.config.rootDir;
  if (!configured) {
    const realFile = await fs.realpath(file);
    if (!containsPath(root, file) || !containsPath(await fs.realpath(root), realFile)) {
      ctx.reportError({ ...diagnostic, message: `Asset outside project requires a configured assets directory: ${file}` });
      return;
    }
    // An image reference alone should not publish arbitrary project files.
    if (kind === "image" && !lookup(realFile)?.startsWith("image/")) {
      ctx.reportError({ ...diagnostic, message: `Unknown image type outside configured assets: ${file}` });
      return;
    }
  }
  const dest = configured ?? path.relative(root, file);
  ctx.assetFiles.set(file, dest);
  return assetUrl(dest);
}
