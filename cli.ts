import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { compileProject, writeLayer1Outputs } from "./core/compiler.js";
import { conflictingInput, publishBuild } from "./core/output.js";
import type { MarkcConfig, ProjectContext, UserMarkcConfig } from "./core/types.js";
import { defaultPlugins } from "./plugins/index.js";
import { renderStaticSite } from "./web/render-site.js";

const USAGE = "Usage: markc <build|check|serve> [config-file] (serve options: --host <host> --port <port>)";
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

  const rootDir = raw.rootDir ? path.resolve(configDir, raw.rootDir) : configDir;
  const outDir = path.resolve(rootDir, raw.outDir ?? "dist");
  if (await conflictingInput(outDir, [absPath])) {
    throw new Error(`Output overlaps config file "${absPath}". Choose another outDir.`);
  }
  return {
    ...raw,
    rootDir,
    plugins: raw.plugins ?? defaultPlugins(),
  };
}

async function compile(config: MarkcConfig, write: boolean, watchFile?: ProjectContext["watchFile"]) {
  const result = await compileProject(config, watchFile);

  if (result.errors.length > 0) {
    const diagnostics = result.errors.map(err => {
      const loc = err.line ? `:${err.line}` : "";
      return `  - [${err.docId}${loc}] (${err.plugin}) ${err.message}`;
    });
    throw new Error(`Found ${result.errors.length} compile error(s):\n${diagnostics.join("\n")}`);
  }

  const symbolCount = Object.keys(result.xref.symbols).length;
  console.log(
    `[markc] Checked ${result.pages.length} doc(s), ${symbolCount} symbol(s) — 0 errors.`,
  );

  if (!write) return;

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

async function main() {
  const command = process.argv[2] ?? "build";
  const { positionals, values } = parseArgs({
    args: process.argv.slice(3),
    options: { host: { type: "string" }, port: { type: "string" }, help: { type: "boolean", short: "h" } },
    allowPositionals: true,
  });
  if (values.help || ["-h", "--help", "help"].includes(command)) {
    console.log(USAGE);
    return;
  }
  if (!["build", "check", "serve"].includes(command) || positionals.length > 1 ||
      (command !== "serve" && (values.port !== undefined || values.host !== undefined))) throw new Error(USAGE);

  const config = await loadConfig(positionals[0]);
  if (command === "serve") {
    const host = values.host?.trim() ?? "127.0.0.1";
    if (!host) throw new Error("--host requires a hostname or IP address");
    const port = Number(values.port ?? 8766);
    if (!/^\d+$/.test(values.port ?? "8766") || !Number.isInteger(port) || port > 65535) {
      throw new Error("--port must be an integer from 0 to 65535");
    }
    const { serve } = await import("./web/serve.js");
    await serve(config, { host, port }, watchFile => compile(config, true, watchFile));
  } else {
    await compile(config, command === "build");
  }
}

main().catch((err) => {
  console.error("[markc] Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
