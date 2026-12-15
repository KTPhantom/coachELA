/**
 * Deterministic scaffolds for the L2 and L3 rungs (06-guided-reveal-spec.md §8).
 * Built from a piece's diff; no model is involved, so a scaffold can never
 * contain more than the piece itself.
 */

export const BLANK = "____";
const MAX_BLANKS = 3;

/** Added lines of a unified diff, without the "+" prefix. */
export function addedLines(diff: string): string[] {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1));
}

const HUNK_GAP = "⋯";

/**
 * The piece as it will read after the change: context and added lines, with
 * a gap marker between hunks. Context lines are code already in the
 * learner's file, so showing them reveals nothing staged.
 */
function pieceLines(diff: string): Array<{ text: string; added: boolean }> {
  const out: Array<{ text: string; added: boolean }> = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("@@")) {
      if (out.length > 0) out.push({ text: HUNK_GAP, added: false });
    } else if (line.startsWith("+")) out.push({ text: line.slice(1), added: true });
    else if (line.startsWith(" ")) out.push({ text: line.slice(1), added: false });
  }
  return out;
}

const DECLARATION =
  /^\s*(export\s+)?(default\s+)?(abstract\s+)?(async\s+)?(function\*?|class|interface|enum|type|def)\b/;
const METHOD_SIGNATURE =
  /^\s*((public|private|protected|static|readonly|async|get|set)\s+)*[\w$]+\s*\([^)]*\)\s*(:\s*[^={]+)?\{\s*$/;
const ARROW_SIGNATURE = /^\s*(export\s+)?(const|let)\s+[\w$]+.*=>\s*\{\s*$/;
const CLOSER = /^\s*[}\])]+[;,]?\s*$/;

function isSignature(line: string): boolean {
  return DECLARATION.test(line) || METHOD_SIGNATURE.test(line) || ARROW_SIGNATURE.test(line);
}

function indentOf(line: string): string {
  return /^\s*/.exec(line)?.[0] ?? "";
}

/**
 * L2 skeleton: signatures and structural closers stay; every run of other
 * lines collapses to one placeholder at that run's indentation.
 */
export function buildSkeleton(diff: string, file: string): string {
  const placeholder = /\.py$/.test(file) ? "..." : "/* … */";
  const out: string[] = [];
  let hiding = false;
  for (const { text: line } of pieceLines(diff)) {
    if (line.trim() === "") {
      if (!hiding) out.push("");
      continue;
    }
    if (line === HUNK_GAP || isSignature(line) || CLOSER.test(line)) {
      out.push(line);
      hiding = false;
    } else if (!hiding) {
      out.push(`${indentOf(line)}${placeholder}`);
      hiding = true;
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export interface FillIn {
  /** The piece (context and added lines) with the chosen added lines replaced by indentation + BLANK. */
  lines: string[];
  /** The hidden lines, trimmed, in the order they appear. */
  answers: string[];
}

const SKIP = /^\s*(import\b|from\s+\S+\s+import\b|export\s+\*|\/\/|#|\/\*|\*|"""|''')/;
const LOGIC_KEYWORDS = /\b(if|else|return|throw|raise|await|yield|for|while|switch|case|try|catch|except)\b/g;
const LOGIC_OPERATORS = /===|!==|==|!=|<=|>=|&&|\|\||\?\?|\band\b|\bor\b|\bnot\b/g;

function logicScore(line: string): number {
  const t = line.trim();
  if (t.length < 6 || CLOSER.test(t) || SKIP.test(t) || isSignature(t)) return 0;
  const keywords = t.match(LOGIC_KEYWORDS)?.length ?? 0;
  const operators = t.match(LOGIC_OPERATORS)?.length ?? 0;
  const calls = t.match(/\(/g)?.length ?? 0;
  return 2 * keywords + operators + calls + t.length / 40;
}

/**
 * L3 fill-in: blanks the 1–3 added lines with the most logic (conditions,
 * returns, throws, calls). Returns undefined when no line is worth blanking.
 */
export function buildFillIn(diff: string): FillIn | undefined {
  const piece = pieceLines(diff);
  const lines = piece.map((l) => l.text);
  // Only staged (added) lines are ever blanked; context is already in the file.
  const candidates = piece
    .map((line, index) => ({ index, score: line.added ? logicScore(line.text) : 0 }))
    .filter((c) => c.score > 0);
  if (candidates.length === 0) return undefined;

  const count = Math.min(MAX_BLANKS, candidates.length >= 6 ? 3 : candidates.length >= 3 ? 2 : 1);
  const chosen = new Set(
    [...candidates].sort((a, b) => b.score - a.score || a.index - b.index).slice(0, count).map((c) => c.index)
  );
  return {
    lines: lines.map((line, index) => (chosen.has(index) ? `${indentOf(line)}${BLANK}` : line)),
    answers: lines.filter((_, index) => chosen.has(index)).map((line) => line.trim()),
  };
}
