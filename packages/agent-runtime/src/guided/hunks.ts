import { diffLines, splitLines } from "../diff.js";

/**
 * A contiguous change to one file, positioned against the file's ORIGINAL
 * content. Hunks of one file never overlap, so any subset of them can be
 * applied to the original independently and in any order.
 */
export interface Hunk {
  id: string;
  file: string;
  /** 0-based index of the first original line this hunk replaces (or inserts before). */
  oldStart: number;
  /** Number of original lines replaced (0 for a pure insertion). */
  oldCount: number;
  /** Replacement lines. */
  newLines: string[];
  /** 0-based index of the first line of this hunk in the fully staged content. */
  newStart: number;
  /** Changed lines (removed + added), for sizing pieces. */
  changedLines: number;
}

/** Computes the hunks that turn `original` into `staged`. */
export function computeHunks(file: string, original: string, staged: string): Hunk[] {
  const ops = diffLines(original, staged);
  const hunks: Hunk[] = [];
  let oldPos = 0;
  let newPos = 0;
  let current: Hunk | undefined;

  for (const op of ops) {
    if (op.kind === "equal") {
      if (current) {
        hunks.push(current);
        current = undefined;
      }
      oldPos++;
      newPos++;
      continue;
    }
    current ??= {
      id: `${file}#h${hunks.length}`,
      file,
      oldStart: oldPos,
      oldCount: 0,
      newLines: [],
      newStart: newPos,
      changedLines: 0,
    };
    if (op.kind === "delete") {
      current.oldCount++;
      oldPos++;
    } else {
      current.newLines.push(op.line);
      newPos++;
    }
    current.changedLines++;
  }
  if (current) hunks.push(current);
  return hunks;
}

/** Applies a subset of one file's hunks to its original content. */
export function applyHunks(original: string, hunks: readonly Hunk[]): string {
  const oldLines = splitLines(original);
  const sorted = [...hunks].sort((a, b) => a.oldStart - b.oldStart);
  const out: string[] = [];
  let pos = 0;
  for (const hunk of sorted) {
    out.push(...oldLines.slice(pos, hunk.oldStart));
    out.push(...hunk.newLines);
    pos = hunk.oldStart + hunk.oldCount;
  }
  out.push(...oldLines.slice(pos));
  return out.join("\n");
}

/** Normalizes line endings to "\n" and reports the original style. */
export function normalizeEol(text: string): { text: string; eol: "\n" | "\r\n" } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return { text: text.replace(/\r\n/g, "\n"), eol };
}

/** Restores a line-ending style on "\n"-normalized text. */
export function restoreEol(text: string, eol: "\n" | "\r\n"): string {
  return eol === "\n" ? text : text.replace(/\n/g, "\r\n");
}
