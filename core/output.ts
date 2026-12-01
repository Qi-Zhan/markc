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
