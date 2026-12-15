import { splitLines } from "../diff.js";
import type { Hunk } from "./hunks.js";

/** Unchanged lines on each side of a hunk that must match for it to be placed. */
export const REBASE_CONTEXT_LINES = 3;

export type RebaseResult =
  | { ok: true; content: string }
  | { ok: false; reason: string };

/**
 * Re-applies a piece's hunks to a file the user changed elsewhere
 * (06-guided-reveal-spec.md §10, "changed elsewhere in the file").
 *
 * Hunks are positioned against the file's original content. `applied` are the
 * hunks of earlier pieces of the same file, already in the file. Each piece
 * hunk is located in `current` by the lines it replaces plus up to
 * REBASE_CONTEXT_LINES lines on each side, taken from the file as CoachELA
 * expects it. The block must occur exactly once; otherwise it is a conflict.
 * All inputs are "\n"-normalized.
 */
export function rebaseHunks(
  original: string,
  applied: readonly Hunk[],
  piece: readonly Hunk[],
  current: string
): RebaseResult {
  const expected = splitLines(applyAll(original, applied));
  const currentLines = splitLines(current);

  const placements: Array<{ at: number; remove: number; insert: string[] }> = [];
  for (const hunk of piece) {
    // Where the hunk starts in the expected file: earlier applied hunks shift it.
    const shift = applied
      .filter((h) => h.oldStart < hunk.oldStart)
      .reduce((sum, h) => sum + h.newLines.length - h.oldCount, 0);
    const start = hunk.oldStart + shift;
    const before = expected.slice(Math.max(0, start - REBASE_CONTEXT_LINES), start);
    const body = expected.slice(start, start + hunk.oldCount);
    const after = expected.slice(start + hunk.oldCount, start + hunk.oldCount + REBASE_CONTEXT_LINES);
    const needle = [...before, ...body, ...after];
    if (needle.length === 0) return { ok: false, reason: "The change has no surrounding code to anchor it." };

    const matches = findAll(currentLines, needle);
    if (matches.length !== 1) {
      return {
        ok: false,
        reason: matches.length === 0
          ? "The code around this change was edited."
          : "The code around this change appears more than once, so its place is ambiguous.",
      };
    }
    placements.push({ at: matches[0] + before.length, remove: hunk.oldCount, insert: hunk.newLines });
  }

  placements.sort((a, b) => a.at - b.at);
  for (let i = 1; i < placements.length; i++) {
    if (placements[i].at < placements[i - 1].at + placements[i - 1].remove) {
      return { ok: false, reason: "Two parts of this change now overlap." };
    }
  }
  // Apply from the bottom up so earlier indices stay valid.
  const out = [...currentLines];
  for (const p of [...placements].reverse()) out.splice(p.at, p.remove, ...p.insert);
  return { ok: true, content: out.join("\n") };
}

function applyAll(original: string, hunks: readonly Hunk[]): string {
  const lines = splitLines(original);
  for (const h of [...hunks].sort((a, b) => b.oldStart - a.oldStart)) lines.splice(h.oldStart, h.oldCount, ...h.newLines);
  return lines.join("\n");
}

function findAll(haystack: readonly string[], needle: readonly string[]): number[] {
  const hits: number[] = [];
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((line, j) => haystack[i + j] === line)) hits.push(i);
  }
  return hits;
}
