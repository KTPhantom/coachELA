/**
 * Guided reveal session types shared by the agent runtime and the webview.
 * See 06-guided-reveal-spec.md.
 *
 * `GuidedSessionView` is the only shape that leaves the extension host. It is
 * built so that hidden code cannot be included: a piece's diff appears only
 * once that piece reaches L4.
 */

export type RevealMode = "teach" | "fast";
export type RevealLevel = "L0" | "L1" | "L2" | "L3" | "L4";
export type PieceState = "hidden" | "questioning" | "revealed" | "applied";
export type AnswerGrade = "correct" | "partial" | "incorrect" | "skipped";
export type GuidedSessionStatus = "ready" | "active" | "stale" | "complete" | "abandoned";

export type GuidedAction =
  | { type: "start" }
  | { type: "answer"; pieceId: string; choiceIndex: number }
  | { type: "hint"; pieceId: string }
  | { type: "reveal"; pieceId: string }
  | { type: "skip"; pieceId: string }
  | { type: "apply"; pieceId: string }
  | { type: "abandon" };

export interface GuidedPieceSummary {
  id: string;
  order: number;
  title: string;
  file: string;
  state: PieceState;
}

export interface GuidedCurrentPiece {
  pieceId: string;
  title: string;
  file: string;
  level: RevealLevel;
  /** Present while the piece is being questioned (L0–L1). Never includes the answer key. */
  question?: { prompt: string; choices: string[] };
  /** Present from L1. */
  hint?: string;
  /** Feedback on the most recent answer. */
  feedback?: { grade: AnswerGrade; message: string };
  /** Present only at L4. */
  reveal?: {
    diff: string;
    whyStack: { what: string; why: string; whyHere: string; whyNot: string; whatBreaks: string };
    concepts: string[];
    risks: string[];
    verification: string[];
  };
}

export interface GuidedSessionView {
  sessionId: string;
  goal: string;
  mode: RevealMode;
  status: GuidedSessionStatus;
  provider: string;
  pieces: GuidedPieceSummary[];
  current?: GuidedCurrentPiece;
  message?: string;
  summary?: { applied: number; total: number; questionsAsked: number; correctFirstTry: number };
}
