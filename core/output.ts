import fs from "node:fs/promises";
import path from "node:path";

const outputNames = ["ir", "raw", "web"];

/** Directories to skip when discovering or watching source files. */
export function excludedOutputs(rootDir: string, outDir: string): string[] {
  if (rootDir === outDir || rootDir.startsWith(outDir + path.sep)) {
    return outputNames.map(name => path.join(outDir, name));
  }
  return [outDir];
}

export const outputMarker = ".markc-output";

export function containsPath(directory: string, file: string): boolean {
  const rel = path.relative(directory, file);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

/** Check both spellings so symlinked inputs cannot be removed by a directory swap. */
export async function conflictingInput(outDir: string, inputs: Iterable<string>) {
  const outputs = outputNames.map(name => path.join(outDir, name));
  const canonical = async (p: string) => fs.realpath(p).catch(error => {
    if (error.code === "ENOENT") return p;
    throw error;
  });
  const realOutputs = await Promise.all(outputs.map(canonical));
  for (const file of inputs) {
    const realFile = await canonical(file);
    if (outputs.some(dir => containsPath(dir, file)) ||
        realOutputs.some(dir => containsPath(dir, realFile))) {
      return file;
    }
  }
}

async function isReplaceable(dir: string) {
  const stat = await fs.lstat(dir).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return true;
  if (!stat.isDirectory()) throw new Error(`Expected an output directory at ${dir}`);
  if (!(await fs.readdir(dir)).length) return true;
  const marker = await fs.readFile(path.join(dir, outputMarker), "utf8").catch(() => "");
  return marker === `markc:${path.basename(dir)}\n`;
}

function unowned(dir: string) {
  return new Error(`Refusing to replace non-empty directory without markc ownership: ${dir}. Choose another outDir or move it aside.`);
}

/** Also guard callers that emit one backend directly, without publishBuild. */
export async function prepareOutput(dir: string) {
  if (!(await isReplaceable(dir))) throw unowned(dir);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, outputMarker), `markc:${path.basename(dir)}\n`);
}

// Builds from before ownership markers have a complete IR, Raw and Web set.
// Retain the entire previous set on first upgrade, including any user additions.
async function checkPreviousBuild(outDir: string) {
  const dirs = outputNames.map(name => path.join(outDir, name));
  const replaceable = await Promise.all(dirs.map(isReplaceable));
  if (replaceable.every(Boolean)) return false;
  const unknown = dirs[replaceable.indexOf(false)];
  if (replaceable.some(Boolean)) throw unowned(unknown);
  const [ir, raw, web] = dirs;
  const index = await fs.readFile(path.join(web, "index.html"), "utf8").catch(() => "");
  const xref = await fs.readFile(path.join(ir, "xref.json"), "utf8").catch(() => "");
  if (!index.includes('id="markc-page-data"') || !xref.includes('"symbols":')) throw unowned(unknown);
  const pages = new Set(await fs.readdir(ir));
  const chapters = await fs.readdir(raw);
  if (!chapters.some(name => name.endsWith(".md") && pages.has(path.basename(name, ".md") + ".json"))) {
    throw unowned(unknown);
  }
  return true;
}

/** Publish only compiler-owned subdirectories. Keep the previous build if emission fails. */
export async function publishBuild(outDir: string, emit: (stage: string) => Promise<void>) {
  await fs.mkdir(outDir, { recursive: true });
  const stage = await fs.mkdtemp(path.join(outDir, ".markc-build-"));
  const lock = path.join(outDir, ".markc-publishing");
  const backups: string[] = [];
  const published: string[] = [];
  let keepBackups = false;
  try {
    await emit(stage);
    await fs.mkdir(lock);
    try {
      const legacy = await checkPreviousBuild(outDir);
      for (const name of outputNames) {
        const dest = path.join(outDir, name);
        try {
          await fs.rename(dest, path.join(stage, `previous-${name}`));
          backups.push(name);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await fs.rename(path.join(stage, name), dest);
        published.push(name);
      }
      if (legacy) {
        keepBackups = true;
        console.log(`[markc] Previous unmarked build preserved in ${stage}`);
      }
    } catch (error) {
      keepBackups = true;
      for (const name of published) await fs.rename(path.join(outDir, name), path.join(stage, name));
      for (const name of backups) await fs.rename(path.join(stage, `previous-${name}`), path.join(outDir, name));
      keepBackups = false;
      throw error;
    } finally {
      await fs.rmdir(lock);
    }
  } finally {
    if (!keepBackups) await fs.rm(stage, { recursive: true, force: true });
  }
}
