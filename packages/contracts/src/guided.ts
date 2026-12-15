/**
 * Guided reveal session types shared by the agent runtime and the webview.
 * See 06-guided-reveal-spec.md.
 *
 * `GuidedSessionView` is the only shape that leaves the extension host. It is
 * built so that hidden code cannot be included: each level adds only the
 * field it allows (L2 `skeleton`, L3 `fillIn`, L4 `reveal`).
 */

/**
 * `build` (default, 07-guided-build-spec.md): the learner writes every step.
 * `fast`: CoachELA reveals and applies each piece. `teach` and `balanced` are
 * spec 06 reveal modes; Build mode uses their question rule (07 §5), and they
 * are no longer offered in the UI.
 */
export type RevealMode = "build" | "teach" | "balanced" | "fast";
export type RevealLevel = "L0" | "L1" | "L2" | "L3" | "L4";
export type PieceState = "hidden" | "questioning" | "revealed" | "applied";
export type AnswerGrade = "correct" | "partial" | "incorrect" | "skipped";
export type GuidedSessionStatus = "ready" | "active" | "needs-attention" | "stale" | "complete" | "abandoned";
/** How a Build step was completed (07 §10). Only `built` means the idea came from the learner. */
export type StepOutcome = "built" | "built-with-help" | "shown" | "skipped";
/** Build-mode help ladder (07 §8): H0 none, H1 question, H2 concept, H3 skeleton, H4 fill-in, H5 full reveal. */
export type HelpRung = "H0" | "H1" | "H2" | "H3" | "H4" | "H5";
export type QuestionType = "predict-choice" | "predict-value" | "locate" | "order" | "fill-in" | "explain";

/** A learner's answer; the kind must match the question type. */
export type GuidedAnswer =
  | { kind: "choice"; index: number }        // predict-choice, locate
  | { kind: "text"; text: string }           // predict-value, explain
  | { kind: "order"; order: number[] }       // order: indices into the shown items
  | { kind: "blanks"; values: string[] };    // fill-in (L3)

export type GuidedAction =
  | { type: "start" }
  | { type: "answer"; pieceId: string; answer: GuidedAnswer }
  | { type: "hint"; pieceId: string }
  | { type: "reveal"; pieceId: string }
  | { type: "skip"; pieceId: string }
  | { type: "dispute"; pieceId: string }
  | { type: "apply"; pieceId: string }
  /**
   * Write it myself (spec §7.1, P1): the learner's complete version of the
   * piece's file. The host may leave `content` out and fill it from the
   * scratch editor it opened.
   */
  | { type: "submit-own"; pieceId: string; content?: string }
  /** Apply the learner's version after it passed its trial run. */
  | { type: "apply-own"; pieceId: string }
  /** Build: check the learner's file for the current step (07 §7). */
  | { type: "check"; pieceId: string }
  /** Build: climb one help rung (07 §8). */
  | { type: "stuck"; pieceId: string }
  /** Build: after a full reveal (H5), write CoachELA's piece into the file; the step counts as shown. */
  | { type: "insert"; pieceId: string }
  /** Build: allow checks to run code (the hidden solution for expected results, then the learner's files) (07 §7.2). */
  | { type: "allow-probes" }
  /** Build: check without running code (model and text checks only). */
  | { type: "decline-probes" }
  /** Build: the learner says a step CoachELA cannot check is done (recorded as unchecked). */
  | { type: "mark-built"; pieceId: string }
  /** Build: leave a finished step for the next one. */
  | { type: "next"; pieceId: string }
  | { type: "verify" }
  | { type: "skip-verify" }
  /** Ready session: run value questions' checks to confirm their answer keys (spec §7.3). */
  | { type: "check-keys" }
  /** Stale session: regenerate the unapplied pieces from the current workspace (spec §10). */
  | { type: "regenerate" }
  | { type: "abandon" };

export interface GuidedPieceSummary {
  id: string;
  order: number;
  title: string;
  file: string;
  state: PieceState;
  checkpoint: boolean;
  /** Build: how the step was completed, once it is. */
  outcome?: StepOutcome;
}

/** A question as the learner sees it. Never includes the answer key. */
export interface GuidedQuestionView {
  type: QuestionType;
  prompt: string;
  /** predict-choice and locate. */
  choices?: string[];
  /** order: the steps, shuffled. */
  items?: string[];
}

export interface GuidedCurrentPiece {
  pieceId: string;
  title: string;
  file: string;
  level: RevealLevel;
  /** Present while the piece is being questioned (L0–L2). */
  question?: GuidedQuestionView;
  /** Present from L1. */
  hint?: string;
  /** Present only at L2: signatures and structure, bodies hidden. */
  skeleton?: string;
  /** Present only at L3: the piece's added lines with 1–3 key lines blanked as `____`. */
  fillIn?: { lines: string[]; blanks: number };
  /** Write it myself is offered (checkpoint pieces, when a verify command is set). */
  canWriteMyself?: boolean;
  /** The learner's own version passed its trial run and may be applied instead (L4 only). */
  ownVersionPassed?: boolean;
  /** Feedback on the most recent answer. */
  feedback?: {
    grade: AnswerGrade;
    message: string;
    /** A model-judged miss the learner may dispute (spec §7.2). */
    disputable?: boolean;
    /** False when the answer key was produced by a model and not executed (spec §7.3). */
    keyVerified?: boolean;
  };
  /** Present only at L4. */
  reveal?: {
    diff: string;
    whyStack: { what: string; why: string; whyHere: string; whyNot: string; whatBreaks: string };
    concepts: string[];
    risks: string[];
    verification: string[];
  };
}

/** One probe (07 §7.2): a call whose expected result came from running the hidden solution. */
export interface ProbeResult {
  expression: string;
  /** What the step's goal requires, as code prints it, or `throws <ErrorName>`. */
  expected: string;
  /** What the learner's code gave. */
  actual: string;
}

/**
 * The current Build step as the learner sees it (07 §6). Never includes the
 * hidden solution except through the rung that allows it: `skeleton` at H3,
 * `fillIn` at H4, `reveal` at H5.
 */
export interface GuidedBuildStep {
  pieceId: string;
  title: string;
  file: string;
  /** The outcome to reach, in words. */
  goal: string;
  /** Names and signatures the step must provide, which later steps and tests rely on. */
  interface: string[];
  /** 0-based line in the learner's current file where the step goes; absent if it could not be placed. */
  line?: number;
  /** `priming`: answer the question first; `writing`: write in the file, then Check; `done`: built or shown, see `check` and `reveal`. */
  phase: "priming" | "writing" | "done";
  /** Set once the step is done. */
  outcome?: StepOutcome;
  question?: GuidedQuestionView;
  /** Feedback on the priming answer. */
  feedback?: GuidedCurrentPiece["feedback"];
  help: HelpRung;
  /** H1 and up. */
  hint?: string;
  /** H2 and up. */
  concept?: { name: string; idea: string };
  /** H3 only. */
  skeleton?: string;
  /** H4 only. */
  fillIn?: { lines: string[]; blanks: number };
  /** H5 only. */
  reveal?: GuidedCurrentPiece["reveal"];
  /** Result of the latest Check. */
  check?: {
    verdict: "built" | "not-yet";
    message: string;
    /** The first probe the learner's code failed. */
    failing?: ProbeResult;
    /** How many probes ran and passed. */
    passed?: number;
    total?: number;
    /** CoachELA could not check this step; the learner may mark it built. */
    canMarkBuilt?: boolean;
  };
}

/** Whether Build checks may run code (07 §7.2): asked once per session. */
export interface GuidedProbeState {
  status: "needs-approval" | "running" | "ready" | "declined" | "unavailable";
  /** Steps with runnable probes. */
  steps: number;
}

/** Checkpoint verification state (spec §6.2 step 5, §12 Verify). */
export interface GuidedVerification {
  pieceId: string;
  /**
   * `checkpoint`: the applied pieces; `own-code`: a trial run of the learner's
   * version, restored afterwards; `build`: checking a Build step that has no
   * probes by running the verify command on the learner's files.
   */
  kind: "checkpoint" | "own-code" | "build";
  command: string;
  status: "awaiting-approval" | "running" | "passed" | "failed";
  output?: string;
}

/**
 * Answer-key checks (spec §7.3), offered while the session is ready. They run
 * model-written code from the hidden solution in a temporary folder outside
 * the workspace, so they need the learner's approval.
 */
export interface GuidedKeyCheck {
  status: "available" | "running" | "done";
  /** Value questions with a runnable check. */
  count: number;
  /** After the run: keys the run confirmed, questions dropped because the run disagreed, and checks that could not run. */
  confirmed?: number;
  dropped?: number;
  unverified?: number;
}

export interface GuidedSessionView {
  sessionId: string;
  goal: string;
  mode: RevealMode;
  status: GuidedSessionStatus;
  provider: string;
  pieces: GuidedPieceSummary[];
  current?: GuidedCurrentPiece;
  verification?: GuidedVerification;
  keyCheck?: GuidedKeyCheck;
  /** Build mode: the step being written (instead of `current`). */
  build?: GuidedBuildStep;
  probes?: GuidedProbeState;
  message?: string;
  summary?: {
    applied: number;
    total: number;
    questionsAsked: number;
    correctFirstTry: number;
    /** Build mode (07 §10). */
    built?: number;
    builtWithHelp?: number;
    shown?: number;
    /** Changed lines the learner wrote (built and built-with-help steps) out of all changed lines. */
    linesWritten?: number;
    linesTotal?: number;
  };
}
