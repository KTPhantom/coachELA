import type { RevealLevel, RevealMode } from "@codedrona/contracts";

export type RevealEvent = "answer-correct" | "answer-incorrect" | "hint" | "reveal" | "skip";

/**
 * Deterministic scaffolding ladder (06-guided-reveal-spec.md §8).
 * No model decides when code is shown.
 *
 * R1 uses L0 (ask), L1 (nudge) and L4 (reveal). Every piece reaches L4 within
 * two user actions: L0 --incorrect--> L1 --incorrect--> L4.
 */
export function initialLevel(mode: RevealMode, hasQuestion: boolean): RevealLevel {
  return mode === "teach" && hasQuestion ? "L0" : "L4";
}

export function nextLevel(level: RevealLevel, event: RevealEvent): RevealLevel {
  if (level === "L4") return "L4";
  switch (event) {
    case "answer-correct":
    case "reveal":
    case "skip":
      return "L4";
    case "hint":
      return level === "L0" ? "L1" : level;
    case "answer-incorrect":
      return level === "L0" ? "L1" : "L4";
  }
}

/** Whether a hint is available at this level (R1 has one hint level). */
export function canHint(level: RevealLevel): boolean {
  return level === "L0";
}
