/** Above this many cells the LCS table is skipped and the diff shows a full replacement. */
const MAX_LCS_CELLS = 4_000_000;

/**
 * Builds a single-hunk unified diff covering the whole file, so the approval
 * view shows every changed line (not a truncated preview).
 */
export function buildUnifiedDiff(oldText: string, newText: string, file: string): string {
  const oldLines = oldText === "" ? [] : oldText.split("\n");
  const newLines = newText === "" ? [] : newText.split("\n");
  const header = [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${oldLines.length === 0 ? 0 : 1},${oldLines.length} +${newLines.length === 0 ? 0 : 1},${newLines.length} @@`,
  ];

  if (oldLines.length * newLines.length > MAX_LCS_CELLS) {
    return [...header, ...oldLines.map((l) => `-${l}`), ...newLines.map((l) => `+${l}`)].join("\n");
  }

  // lcs[i][j] = length of the longest common subsequence of oldLines[i..] and newLines[j..]
  const rows = oldLines.length + 1;
  const cols = newLines.length + 1;
  const lcs = new Uint32Array(rows * cols);
  for (let i = oldLines.length - 1; i >= 0; i--) {
    for (let j = newLines.length - 1; j >= 0; j--) {
      lcs[i * cols + j] = oldLines[i] === newLines[j]
        ? lcs[(i + 1) * cols + j + 1] + 1
        : Math.max(lcs[(i + 1) * cols + j], lcs[i * cols + j + 1]);
    }
  }

  const body: string[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      body.push(` ${oldLines[i]}`);
      i++;
      j++;
    } else if (lcs[(i + 1) * cols + j] >= lcs[i * cols + j + 1]) {
      body.push(`-${oldLines[i++]}`);
    } else {
      body.push(`+${newLines[j++]}`);
    }
  }
  while (i < oldLines.length) body.push(`-${oldLines[i++]}`);
  while (j < newLines.length) body.push(`+${newLines[j++]}`);

  return [...header, ...body].join("\n");
}
