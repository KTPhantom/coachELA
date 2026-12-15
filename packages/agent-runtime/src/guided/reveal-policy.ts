import type { QuestionType, RevealLevel, RevealMode } from "@codedrona/contracts";

export type RevealEvent = "answer-correct" | "answer-partial" | "answer-incorrect" | "hint" | "reveal" | "skip";

/** Mastery below this, or any recorded misconception, makes Balanced mode ask (spec §5). */
export const BALANCED_MASTERY_THRESHOLD = 0.6;

const LADDER: readonly RevealLevel[] = ["L0", "L1", "L2", "L3", "L4"];

function up(level: RevealLevel): RevealLevel {
  return LADDER[Math.min(LADDER.indexOf(level) + 1, LADDER.length - 1)];
}

function atLeast(level: RevealLevel, floor: RevealLevel): RevealLevel {
  return LADDER.indexOf(level) >= LADDER.indexOf(floor) ? level : floor;
}

/** What Balanced mode knows about one of a piece's concepts. `mastery` is undefined with no history. */
export interface ConceptEvidence {
  mastery?: number;
  misconceptions: number;
}

/**
 * Balanced mode asks when any concept is weak, misunderstood, or has no
 * history yet (open question §20.3, resolved as "ask": the cautious choice).
 */
export function balancedNeedsQuestion(concepts: readonly ConceptEvidence[]): boolean {
  if (concepts.length === 0) return true;
  return concepts.some((c) => c.mastery === undefined || c.mastery < BALANCED_MASTERY_THRESHOLD || c.misconceptions > 0);
}

/**
 * Deterministic scaffolding ladder (06-guided-reveal-spec.md §8).
 * No model decides when code is shown.
 */
export function initialLevel(mode: RevealMode, hasQuestion: boolean, needsQuestion = true): RevealLevel {
  if (!hasQuestion || mode === "fast") return "L4";
  if (mode === "balanced" && !needsQuestion) return "L4";
  return "L0";
}

/**
 * Every event either reveals or climbs at least one rung, so any piece
 * reaches L4 within four user actions: L0 → L1 → L2 → L3 → L4.
 */
export function nextLevel(level: RevealLevel, event: RevealEvent, questionType?: QuestionType): RevealLevel {
  if (level === "L4") return "L4";
  switch (event) {
    case "answer-correct":
    case "reveal":
    case "skip":
      return "L4";
    case "answer-incorrect":
      return up(level);
    case "answer-partial":
      // A partial Explain answer jumps straight to the skeleton (§8, L2).
      return questionType === "explain" ? atLeast(up(level), "L2") : up(level);
    case "hint":
      // Hints climb to L3 at most; the last step to L4 is always the learner's choice or answer.
      return level === "L3" ? "L3" : up(level);
  }
}

/** Whether a further hint is available at this level. */
export function canHint(level: RevealLevel): boolean {
  return level === "L0" || level === "L1" || level === "L2";
}
