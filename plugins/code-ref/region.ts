const REGION_START_RE = /^\s*(?:\/\/|#)\s*@region:\s*(\S+)\s*$/;
const REGION_END_RE = /^\s*(?:\/\/|#)\s*@endregion:\s*(\S+)\s*$/;

/** Removes common leading whitespace across all non-empty lines. */
export function dedentLines(lines: string[]): string[] {
  let minIndent = Infinity;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const match = line.match(/^(\s*)/);
    const indent = match ? match[1].length : 0;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return lines;
  return lines.map((line) =>
    line.trim().length === 0 ? "" : line.slice(minIndent),
  );
}

interface RegionDiagnostic {
  message: string;
  sourceLine: number;
}

export interface ExtractedSlice {
  code: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  /** Map from nested `@region` name to 1-based line numbers inside the cleaned `code`. */
  subRegions: Map<string, Set<number>>;
  diagnostics: RegionDiagnostic[];
}

/**
 * Cleans nested `@region` / `@endregion` markers from a raw slice of lines,
 * validates that every nested region is properly opened and closed, applies
 * common-indent dedenting, and records 1-based line indices inside `code`.
 */
export function cleanAndIndexSlice(
  rawLines: string[],
  firstSourceLine: number,
  lastSourceLine: number,
): ExtractedSlice {
  const cleaned: string[] = [];
  const cleanedSourceLines: number[] = [];
  const active = new Map<string, number>(); // regionName -> source line number
  const subRegions = new Map<string, Set<number>>();
  const diagnostics: RegionDiagnostic[] = [];

  type BlankEntry = { text: string; sourceLine: number; regions: string[] };
  let gapSegments: BlankEntry[][] = [];
  let currentGap: BlankEntry[] = [];
  let markerInGap = false;

  const emitEntry = (text: string, sourceLine: number, regions: Iterable<string>) => {
    cleaned.push(text);
    cleanedSourceLines.push(sourceLine);
    const lineNo = cleaned.length;
    for (const name of regions) {
      subRegions.get(name)!.add(lineNo);
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const sourceLine = firstSourceLine + i;

    const startMatch = rawLine.match(REGION_START_RE);
    if (startMatch) {
      const name = startMatch[1];
      if (active.has(name)) {
        diagnostics.push({
          message: `Duplicate open "@region: ${name}" at line ${sourceLine} (already opened at line ${active.get(name)})`,
          sourceLine,
        });
      } else {
        active.set(name, sourceLine);
      }
      if (!subRegions.has(name)) subRegions.set(name, new Set());
      markerInGap = true;
      if (currentGap.length > 0) {
        gapSegments.push(currentGap);
        currentGap = [];
      }
      continue;
    }

    const endMatch = rawLine.match(REGION_END_RE);
    if (endMatch) {
      const name = endMatch[1];
      if (!active.has(name)) {
        diagnostics.push({
          message: `Unexpected "@endregion: ${name}" at line ${sourceLine} with no matching "@region: ${name}"`,
          sourceLine,
        });
      } else {
        active.delete(name);
      }
      markerInGap = true;
      if (currentGap.length > 0) {
        gapSegments.push(currentGap);
        currentGap = [];
      }
      continue;
    }

    if (rawLine.trim().length === 0) {
      currentGap.push({ text: rawLine, sourceLine, regions: Array.from(active.keys()) });
      continue;
    }

    // Flush blank lines before this non-blank line (skipping leading blanks at slice start).
    // When interior @region/@endregion markers split a blank run (e.g. ruff PEP 8 spacing
    // before and after a marker comment), keep only the longest single segment instead of
    // concatenating them into 4+ blank lines.
    if (cleaned.length > 0) {
      if (markerInGap) {
        if (currentGap.length > 0) gapSegments.push(currentGap);
        let best: BlankEntry[] = [];
        for (const seg of gapSegments) {
          if (seg.length > best.length) best = seg;
        }
        for (const entry of best) {
          emitEntry(entry.text, entry.sourceLine, entry.regions);
        }
      } else {
        for (const entry of currentGap) {
          emitEntry(entry.text, entry.sourceLine, entry.regions);
        }
      }
    }
    gapSegments = [];
    currentGap = [];
    markerInGap = false;

    emitEntry(rawLine, sourceLine, active.keys());
  }

  for (const [name, openLine] of active.entries()) {
    diagnostics.push({
      message: `Unclosed "@region: ${name}" opened at line ${openLine} (missing "@endregion: ${name}")`,
      sourceLine: openLine,
    });
  }

  // Trim leading/trailing blank lines from each sub-region span.
  const trimmedSubRegions = new Map<string, Set<number>>();
  for (const [name, lineSet] of subRegions.entries()) {
    const sorted = Array.from(lineSet)
      .filter((ln) => ln >= 1 && ln <= cleaned.length)
      .sort((a, b) => a - b);
    let lo = 0;
    while (lo < sorted.length && cleaned[sorted[lo] - 1].trim().length === 0) {
      lo++;
    }
    let hi = sorted.length;
    while (hi > lo && cleaned[sorted[hi - 1] - 1].trim().length === 0) {
      hi--;
    }
    trimmedSubRegions.set(name, new Set(sorted.slice(lo, hi)));
  }

  const dedented = dedentLines(cleaned);
  return {
    code: dedented.join("\n"),
    startLine: cleaned.length > 0 ? cleanedSourceLines[0] : firstSourceLine,
    endLine: cleaned.length > 0 ? cleanedSourceLines[cleaned.length - 1] : lastSourceLine,
    lineCount: dedented.length,
    subRegions: trimmedSubRegions,
    diagnostics,
  };
}

/**
 * Extracts lines between `// @region: <name>` (or `# @region: <name>`)
 * and `// @endregion: <name>` (or `# @endregion: <name>`), stripping nested
 * region markers and recording their line indices for `focus="..."`.
 */
export function extractRegion(
  content: string,
  regionName: string,
): ExtractedSlice | null {
  const lines = content.split(/\r?\n/);

  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startIdx === -1) {
      const m = lines[i].match(REGION_START_RE);
      if (m && m[1] === regionName) startIdx = i + 1;
    } else {
      const m = lines[i].match(REGION_END_RE);
      if (m && m[1] === regionName) {
        endIdx = i;
        break;
      }
    }
  }

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return null;
  const extracted = cleanAndIndexSlice(
    lines.slice(startIdx, endIdx),
    startIdx + 1,
    endIdx,
  );
  if (extracted.lineCount === 0) return null;
  return extracted;
}
