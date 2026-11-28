import type { CompileError, SymbolEntry, SymbolRegistry } from "./types.js";

/**
 * Global Symbol Table supporting scoped namespaces (`docId#localId`).
 *
 * Why namespaces?
 *   - Chapter 02 (`gemm`) and Chapter 05 (`vllm`) can both define `step1`
 *     as `gemm#step1` and `vllm#step1` without colliding.
 *   - Inside `gemm.md`, writing `:ref[step22]` or `:ref[#step22]` resolves locally to `gemm#step22`.
 *   - From `train.md`, writing `:ref[gemm#step22]` resolves across documents.
 */
export class SymbolTable implements SymbolRegistry {
  private readonly map = new Map<string, SymbolEntry>();
  private readonly onError: (err: CompileError) => void;

  constructor(onError: (err: CompileError) => void) {
    this.onError = onError;
  }

  register(entry: SymbolEntry, line?: number): void {
    if (this.map.has(entry.id)) {
      this.onError({
        docId: entry.docId,
        plugin: "symbol-table",
        message: `Duplicate symbol ID "${entry.id}"`,
        line,
      });
      return;
    }
    this.map.set(entry.id, entry);
  }

  get(fullId: string): SymbolEntry | undefined {
    return this.map.get(fullId);
  }

  resolve(rawRef: string, currentDocId: string): SymbolEntry | undefined {
    const trimmed = rawRef.trim();
    if (!trimmed) return undefined;

    // Leading `#step22` means local to the current document
    if (trimmed.startsWith("#")) {
      return this.map.get(`${currentDocId}${trimmed}`);
    }
    if (trimmed.includes("#")) {
      return this.map.get(trimmed);
    }
    return this.map.get(`${currentDocId}#${trimmed}`);
  }

  all(): Record<string, SymbolEntry> {
    return Object.fromEntries(this.map.entries());
  }

  pick(ids: Iterable<string>): Record<string, SymbolEntry> {
    const subset: Record<string, SymbolEntry> = {};
    for (const id of ids) {
      const entry = this.map.get(id);
      if (entry) {
        subset[id] = entry;
      }
    }
    return subset;
  }
}
