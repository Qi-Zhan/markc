#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(path.dirname(selfPath), "..");
const tsxBin = path.join(
  pkgRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tsx.cmd" : "tsx",
);
const cliEntry = path.join(pkgRoot, "cli.ts");

const result = spawnSync(tsxBin, [cliEntry, ...process.argv.slice(2)], {
  stdio: "inherit",
  cwd: process.cwd(),
});

if (result.error) {
  console.error("[markc] Failed to launch CLI:", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 0);
