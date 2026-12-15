import { addedLines } from "./scaffolds.js";

/** Declarations recognised in added lines; group 1 is the declared name. */
const DECLARATIONS: readonly RegExp[] = [
  // JavaScript / TypeScript
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
  /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  // Python
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
  /^\s*class\s+([A-Za-z_]\w*)\s*[(:]/,
];

/** The declaration line without its body: `{`, a Python `:`, or what follows an arrow's `=>`. */
function signature(line: string): string {
  const trimmed = line.trim();
  const arrow = trimmed.indexOf("=>");
  if (arrow >= 0 && /(?:const|let|var)\s/.test(trimmed)) return trimmed.slice(0, arrow + 2).trim();
  return trimmed.replace(/\s*\{\s*$/, "").replace(/:\s*$/, "").replace(/\s*\{.*\}\s*;?$/, "");
}

/**
 * The interface a Build step must provide (07-guided-build-spec.md §6): the
 * signatures it declares that the rest of the solution uses. Without them a
 * correct step could still break later steps and tests by choosing other
 * names. Helpers nothing else uses are left to the learner to name.
 *
 * @param diff     the step's diff
 * @param elsewhere the rest of the solution: other steps' added lines and other files
 */
export function interfaceOf(diff: string, elsewhere: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const line of addedLines(diff)) {
    for (const pattern of DECLARATIONS) {
      const name = pattern.exec(line)?.[1];
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (new RegExp(`(^|[^\\w$])${name.replace(/\$/g, "\\$")}([^\\w$]|$)`, "m").test(elsewhere)) {
        result.push(signature(line));
      }
      break;
    }
  }
  return result;
}
