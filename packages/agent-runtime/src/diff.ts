/** Above this many cells the LCS table is skipped and the diff is a full replacement. */
const MAX_LCS_CELLS = 4_000_000;

export type DiffOp =
  | { kind: "equal"; oldIndex: number; newIndex: number; line: string }
  | { kind: "delete"; oldIndex: number; line: string }
  | { kind: "insert"; newIndex: number; line: string };

/** Splits text into lines; the empty string has no lines. */
export function splitLines(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

/** Line-level diff (longest common subsequence) from oldText to newText. */
export function diffLines(oldText: string, newText: string): DiffOp[] {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  if (oldLines.length * newLines.length > MAX_LCS_CELLS) {
    return [
      ...oldLines.map((line, oldIndex): DiffOp => ({ kind: "delete", oldIndex, line })),
      ...newLines.map((line, newIndex): DiffOp => ({ kind: "insert", newIndex, line })),
    ];
  }

  // lcs[i][j] = length of the longest common subsequence of oldLines[i..] and newLines[j..]
  const cols = newLines.length + 1;
  const lcs = new Uint32Array((oldLines.length + 1) * cols);
  for (let i = oldLines.length - 1; i >= 0; i--) {
    for (let j = newLines.length - 1; j >= 0; j--) {
      lcs[i * cols + j] = oldLines[i] === newLines[j]
        ? lcs[(i + 1) * cols + j + 1] + 1
        : Math.max(lcs[(i + 1) * cols + j], lcs[i * cols + j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "equal", oldIndex: i, newIndex: j, line: oldLines[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * cols + j] >= lcs[i * cols + j + 1]) {
      ops.push({ kind: "delete", oldIndex: i, line: oldLines[i++] });
    } else {
      ops.push({ kind: "insert", newIndex: j, line: newLines[j++] });
    }
  }
  while (i < oldLines.length) ops.push({ kind: "delete", oldIndex: i, line: oldLines[i++] });
  while (j < newLines.length) ops.push({ kind: "insert", newIndex: j, line: newLines[j++] });
  return ops;
}

function opPrefix(op: DiffOp): string {
  return op.kind === "equal" ? " " : op.kind === "delete" ? "-" : "+";
}

/**
 * Builds a unified diff.
 *
 * Without `contextLines`, the result is a single hunk covering the whole file,
 * so an approval view shows every line. With `contextLines`, only changed
 * regions plus that many surrounding lines are shown, in standard hunks.
 */
export function buildUnifiedDiff(oldText: string, newText: string, file: string, contextLines?: number): string {
  const ops = diffLines(oldText, newText);
  const header = [`--- a/${file}`, `+++ b/${file}`];

  if (contextLines === undefined) {
    const oldCount = splitLines(oldText).length;
    const newCount = splitLines(newText).length;
    return [
      ...header,
      `@@ -${oldCount === 0 ? 0 : 1},${oldCount} +${newCount === 0 ? 0 : 1},${newCount} @@`,
      ...ops.map((op) => `${opPrefix(op)}${op.line}`),
    ].join("\n");
  }

  // Mark which ops to show: every change, plus contextLines equal ops on each side.
  const show = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, index) => {
    if (op.kind === "equal") return;
    for (let k = Math.max(0, index - contextLines); k <= Math.min(ops.length - 1, index + contextLines); k++) {
      show[k] = true;
    }
  });

  const lines = [...header];
  let index = 0;
  while (index < ops.length) {
    if (!show[index]) {
      index++;
      continue;
    }
    const start = index;
    while (index < ops.length && show[index]) index++;
    const hunk = ops.slice(start, index);

    // Position of the hunk in each file (1-based), derived from the ops before it.
    let oldPos = 0;
    let newPos = 0;
    for (const op of ops.slice(0, start)) {
      if (op.kind !== "insert") oldPos++;
      if (op.kind !== "delete") newPos++;
    }
    const oldCount = hunk.filter((op) => op.kind !== "insert").length;
    const newCount = hunk.filter((op) => op.kind !== "delete").length;
    lines.push(`@@ -${oldCount === 0 ? oldPos : oldPos + 1},${oldCount} +${newCount === 0 ? newPos : newPos + 1},${newCount} @@`);
    for (const op of hunk) lines.push(`${opPrefix(op)}${op.line}`);
  }
  return lines.join("\n");
}

/**
 * Returns the 0-based line range of `after` that differs from `before`,
 * or the insertion point when lines were only deleted.
 */
export function changedLineRange(before: string, after: string): { startLine: number; endLine: number } {
  let start = Number.POSITIVE_INFINITY;
  let end = -1;
  let newPos = 0;
  for (const op of diffLines(before, after)) {
    if (op.kind === "insert") {
      start = Math.min(start, op.newIndex);
      end = Math.max(end, op.newIndex);
    } else if (op.kind === "delete") {
      start = Math.min(start, newPos);
      end = Math.max(end, newPos);
    }
    if (op.kind !== "delete") newPos++;
  }
  if (end < 0) return { startLine: 0, endLine: 0 };
  const lastLine = Math.max(0, splitLines(after).length - 1);
  return { startLine: Math.min(start, lastLine), endLine: Math.min(end, lastLine) };
}
