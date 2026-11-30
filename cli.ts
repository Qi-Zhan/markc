import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { compileProject, writeLayer1Outputs } from "./core/compiler.js";
import { publishBuild } from "./core/output.js";
import type { MarkcConfig, UserMarkcConfig } from "./core/types.js";
import { defaultPlugins } from "./plugins/index.js";
import { renderStaticSite } from "./web/render-site.js";

const VALID_COMMANDS = new Set(["build", "check"]);
const DEFAULT_CONFIG_CANDIDATES = [
  "markc.config.ts",
  "markc.config.mjs",
  "markc.config.js",
  "markc.config.json",
];

async function resolveConfigPath(explicitPath?: string): Promise<string> {
  if (explicitPath) {
    return path.resolve(process.cwd(), explicitPath);
  }
  for (const name of DEFAULT_CONFIG_CANDIDATES) {
    const candidate = path.resolve(process.cwd(), name);
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    `No config file found in ${process.cwd()} (expected one of: ${DEFAULT_CONFIG_CANDIDATES.join(", ")})`,
  );
}

async function loadConfig(explicitPath?: string): Promise<MarkcConfig> {
  const absPath = await resolveConfigPath(explicitPath);
  const configDir = path.dirname(absPath);

  let raw: UserMarkcConfig;
  if (absPath.endsWith(".json")) {
    raw = JSON.parse(await fs.readFile(absPath, "utf8")) as UserMarkcConfig;
  } else {
    const mod = await import(pathToFileURL(absPath).href);
    raw = (mod.default ?? mod) as UserMarkcConfig;
  }

  return {
    ...raw,
    rootDir: raw.rootDir ? path.resolve(configDir, raw.rootDir) : configDir,
    plugins: raw.plugins ?? defaultPlugins(),
  };
}

async function main() {
  const command = process.argv[2] ?? "build";
  const configArg = process.argv[3];

  if (command === "-h" || command === "--help" || command === "help") {
    console.log("Usage: markc <build|check> [config-file]");
    return;
  }

  if (!VALID_COMMANDS.has(command)) {
    console.error(`Usage: markc <build|check> [config-file]`);
    console.error(`Unknown command: "${command}"`);
    process.exit(1);
  }

  const config = await loadConfig(configArg);
  const result = await compileProject(config);

  if (result.errors.length > 0) {
    console.error(`\n[markc] Found ${result.errors.length} compile error(s):`);
    for (const err of result.errors) {
      const loc = err.line ? `:${err.line}` : "";
      console.error(`  - [${err.docId}${loc}] (${err.plugin}) ${err.message}`);
    }
    process.exit(1);
  }

  const symbolCount = Object.keys(result.xref.symbols).length;
  console.log(
    `[markc] Checked ${result.pages.length} doc(s), ${symbolCount} symbol(s) — 0 errors.`,
  );

  if (command === "check") {
    return;
  }

  const outDir = path.resolve(config.rootDir, config.outDir ?? "dist");
  await publishBuild(outDir, async (stage) => {
    await writeLayer1Outputs(stage, result, config);
    await renderStaticSite(stage, result, config);
  });

  console.log(`[markc] Outputs written to:`);
  console.log(`  - Layer 1 IR & xref.json : ${path.join(outDir, "ir")}`);
  console.log(`  - Raw Markdown (export)  : ${path.join(outDir, "raw")}`);
  console.log(`  - Interactive Web        : ${path.join(outDir, "web/index.html")}`);
}

main().catch((err) => {
  console.error("[markc] Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
