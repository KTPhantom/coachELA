import { ASTParser, type ExtractedSymbol } from "@codedrona/ast-engine";
import { computeHunks, type Hunk } from "./hunks.js";

/** A file in a staged solution. Contents are "\n"-normalized. */
export interface StagedFileContent {
  path: string;
  originalContent: string;
  stagedContent: string;
}

export interface DraftPiece {
  id: string;
  order: number;
  title: string;
  file: string;
  hunks: Hunk[];
  dependsOn: string[];
  checkpoint: boolean;
  changedLines: number;
}

/** Sessions with more pieces than this fall back to one piece per file. */
export const MAX_PIECES = 15;

const HEADER_KEY = "__header__";
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$/;

/**
 * Mechanical decomposition (06-guided-reveal-spec.md §6.2, R1):
 * per-file hunks grouped by the symbol they change, files ordered so that a
 * file comes after the changed files it imports, tests last.
 *
 * Every hunk ends up in exactly one piece (see `checkCoverage`).
 */
export function decompose(files: readonly StagedFileContent[]): DraftPiece[] {
  const parser = new ASTParser();
  const orderedFiles = orderFiles(files, parser);

  const groups: Array<{ file: string; key: string; title: string; hunks: Hunk[] }> = [];
  for (const file of orderedFiles) {
    const hunks = computeHunks(file.path, file.originalContent, file.stagedContent);
    if (hunks.length === 0) continue;
    const symbols = parser.parseFile(file.path, file.stagedContent).symbols
      .slice()
      .sort((a, b) => a.range.start.line - b.range.start.line);

    const fileGroups: typeof groups = [];
    for (const hunk of hunks) {
      const symbol = symbolForHunk(hunk, symbols);
      const key = symbol ? symbolKey(symbol) : HEADER_KEY;
      const existing = fileGroups.find((g) => g.key === key);
      if (existing) existing.hunks.push(hunk);
      else fileGroups.push({ file: file.path, key, title: titleFor(symbol, file), hunks: [hunk] });
    }

    // Import/setup changes are only meaningful with the code that uses them.
    const header = fileGroups.findIndex((g) => g.key === HEADER_KEY);
    if (header >= 0 && fileGroups.length > 1) {
      const [headerGroup] = fileGroups.splice(header, 1);
      fileGroups[0].hunks.unshift(...headerGroup.hunks);
    }
    groups.push(...fileGroups);
  }

  const grouped = groups.length > MAX_PIECES ? groupPerFile(groups) : groups;
  return toPieces(grouped, orderedFiles, parser);
}

/** True when the pieces cover every hunk of every file exactly once. */
export function checkCoverage(files: readonly StagedFileContent[], pieces: readonly DraftPiece[]): boolean {
  const expected = files.flatMap((f) => computeHunks(f.path, f.originalContent, f.stagedContent).map((h) => h.id));
  const actual = pieces.flatMap((p) => p.hunks.map((h) => h.id));
  return expected.length === actual.length && new Set(actual).size === actual.length
    && expected.every((id) => actual.includes(id));
}

function symbolForHunk(hunk: Hunk, symbols: readonly ExtractedSymbol[]): ExtractedSymbol | undefined {
  const end = hunk.newStart + hunk.newLines.length;
  // A hunk that introduces a declaration belongs to that declaration.
  const introduced = symbols.find((s) => s.range.start.line >= hunk.newStart && s.range.start.line < end);
  if (introduced) return introduced;
  // Otherwise it belongs to the closest declaration above it.
  let enclosing: ExtractedSymbol | undefined;
  for (const symbol of symbols) {
    if (symbol.range.start.line < hunk.newStart) enclosing = symbol;
  }
  return enclosing;
}

function symbolKey(symbol: ExtractedSymbol): string {
  return symbol.parentSymbol ? `${symbol.parentSymbol}.${symbol.name}` : symbol.name;
}

function titleFor(symbol: ExtractedSymbol | undefined, file: StagedFileContent): string {
  if (!symbol) return file.originalContent === "" ? `Set up ${file.path}` : `Imports and setup in ${file.path}`;
  switch (symbol.kind) {
    case "class": return `\`${symbol.name}\` class in ${file.path}`;
    case "interface": return `\`${symbol.name}\` interface in ${file.path}`;
    case "method": return `\`${symbolKey(symbol)}()\` in ${file.path}`;
    default: return `\`${symbol.name}()\` in ${file.path}`;
  }
}

function groupPerFile(groups: ReadonlyArray<{ file: string; key: string; title: string; hunks: Hunk[] }>) {
  const byFile = new Map<string, { file: string; key: string; title: string; hunks: Hunk[] }>();
  for (const group of groups) {
    const existing = byFile.get(group.file);
    if (existing) existing.hunks.push(...group.hunks);
    else byFile.set(group.file, { file: group.file, key: group.file, title: `Changes to ${group.file}`, hunks: [...group.hunks] });
  }
  return [...byFile.values()];
}

function toPieces(
  groups: ReadonlyArray<{ file: string; title: string; hunks: Hunk[]; checkpoint?: boolean }>,
  orderedFiles: readonly StagedFileContent[],
  parser: ASTParser
): DraftPiece[] {
  const imports = importMap(orderedFiles, parser);
  const pieces: DraftPiece[] = [];
  groups.forEach((group, index) => {
    const id = `piece-${index + 1}`;
    const dependsOn = pieces
      .filter((p) => p.file === group.file || imports.get(group.file)?.has(p.file))
      .map((p) => p.id);
    pieces.push({
      id,
      order: index + 1,
      title: group.title,
      file: group.file,
      hunks: [...group.hunks].sort((a, b) => a.oldStart - b.oldStart),
      dependsOn,
      checkpoint: group.checkpoint ?? false,
      changedLines: group.hunks.reduce((sum, h) => sum + h.changedLines, 0),
    });
  });
  // The complete solution is always expected to build.
  if (pieces.length > 0) pieces[pieces.length - 1].checkpoint = true;
  return pieces;
}

/** A model's proposed grouping (spec §6.2 step 2): pieces as hunk ids, in teaching order. */
export interface ProposedGrouping {
  pieces: Array<{ title: string; hunkIds: string[]; checkpoint: boolean }>;
}

const MAX_TITLE_LENGTH = 100;

/**
 * Accepts a model's grouping only if it is a pure regrouping of the
 * mechanical hunks: every hunk exactly once, no unknown ids, one file per
 * piece, imported files before the files that import them, short titles that
 * do not quote the code. Otherwise returns the reasons, for a retry or a
 * fallback to the mechanical pieces.
 */
export function applyGrouping(
  files: readonly StagedFileContent[],
  mechanical: readonly DraftPiece[],
  proposal: ProposedGrouping,
  leaks: (hunks: readonly Hunk[], title: string) => boolean
): { ok: true; pieces: DraftPiece[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const byId = new Map(mechanical.flatMap((p) => p.hunks).map((h) => [h.id, h]));
  const seen = new Set<string>();

  if (proposal.pieces.length === 0 || proposal.pieces.length > MAX_PIECES) {
    errors.push(`Propose between 1 and ${MAX_PIECES} pieces.`);
  }
  const groups = proposal.pieces.map((piece, index) => {
    const hunks: Hunk[] = [];
    for (const id of piece.hunkIds) {
      const hunk = byId.get(id);
      if (!hunk) errors.push(`Piece ${index + 1} names unknown hunk "${id}".`);
      else if (seen.has(id)) errors.push(`Hunk "${id}" appears in more than one piece.`);
      else {
        seen.add(id);
        hunks.push(hunk);
      }
    }
    const fileSet = new Set(hunks.map((h) => h.file));
    if (hunks.length === 0) errors.push(`Piece ${index + 1} has no hunks.`);
    if (fileSet.size > 1) errors.push(`Piece ${index + 1} spans several files; keep each piece in one file.`);
    const title = piece.title.trim();
    if (!title || title.length > MAX_TITLE_LENGTH) errors.push(`Piece ${index + 1} needs a title of at most ${MAX_TITLE_LENGTH} characters.`);
    else if (leaks(hunks, title)) errors.push(`Piece ${index + 1}'s title quotes the code.`);
    return { file: hunks[0]?.file ?? "", title, hunks, checkpoint: piece.checkpoint };
  });
  const missing = [...byId.keys()].filter((id) => !seen.has(id));
  if (missing.length > 0) errors.push(`Missing hunks: ${missing.join(", ")}.`);

  const parser = new ASTParser();
  const imports = importMap(files, parser);
  groups.forEach((group, index) => {
    const deps = imports.get(group.file) ?? new Set<string>();
    const late = groups.findIndex((other, j) => j > index && deps.has(other.file));
    if (late >= 0) errors.push(`Piece ${index + 1} (${group.file}) comes before piece ${late + 1}, which changes a file it imports.`);
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, pieces: toPieces(groups, orderFiles(files, parser), parser) };
}

/** Orders files so imported changed files come first and test files come last. */
function orderFiles(files: readonly StagedFileContent[], parser: ASTParser): StagedFileContent[] {
  const imports = importMap(files, parser);
  const remaining = [...files].sort((a, b) => Number(TEST_FILE.test(a.path)) - Number(TEST_FILE.test(b.path)));
  const ordered: StagedFileContent[] = [];
  while (remaining.length > 0) {
    // First file whose changed-file imports are all placed; on a cycle, take the first remaining.
    const ready = remaining.findIndex((f) =>
      [...(imports.get(f.path) ?? [])].every((dep) => ordered.some((o) => o.path === dep))
    );
    ordered.push(...remaining.splice(ready >= 0 ? ready : 0, 1));
  }
  return ordered;
}

/** Maps each changed file to the other changed files it imports. */
function importMap(files: readonly StagedFileContent[], parser: ASTParser): Map<string, Set<string>> {
  const byStem = new Map(files.map((f) => [stripExtension(f.path), f.path]));
  const result = new Map<string, Set<string>>();
  for (const file of files) {
    const deps = new Set<string>();
    for (const imp of parser.parseFile(file.path, file.stagedContent).imports) {
      const target = resolveImport(file.path, imp.source);
      const match = target ? byStem.get(target) : undefined;
      if (match && match !== file.path) deps.add(match);
    }
    result.set(file.path, deps);
  }
  return result;
}

function resolveImport(fromFile: string, source: string): string | undefined {
  if (source.startsWith(".")) {
    const dir = fromFile.split("/").slice(0, -1);
    for (const part of source.split("/")) {
      if (part === "..") dir.pop();
      else if (part !== ".") dir.push(part);
    }
    return stripExtension(dir.join("/"));
  }
  // Python-style absolute module ("app.service") or bare path.
  if (/^[\w.]+$/.test(source) && source.includes(".")) return source.replace(/\./g, "/");
  return undefined;
}

function stripExtension(path: string): string {
  return path.replace(/\.(ts|tsx|js|jsx|mjs|cjs|py)$/, "");
}
