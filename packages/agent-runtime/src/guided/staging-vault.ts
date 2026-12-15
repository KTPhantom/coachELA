import type {
  AnswerGrade,
  ExplainabilityContract,
  GuidedBuildStep,
  GuidedKeyCheck,
  GuidedProbeState,
  HelpRung,
  StepOutcome,
  GuidedQuestionView,
  GuidedSessionStatus,
  GuidedSessionView,
  GuidedVerification,
  PieceState,
  RevealLevel,
  RevealMode,
  TaskBudget,
} from "@codedrona/contracts";
import type { Question } from "../agents/question-agent.js";
import type { DraftPiece } from "./decomposer.js";
import { addedLines, type FillIn } from "./scaffolds.js";

export interface Attempt {
  answer: string;
  grade: AnswerGrade;
  message: string;
  at: string;
  /** A model-judged `incorrect` the learner may dispute (spec §7.2). */
  disputable?: boolean;
  disputed?: boolean;
  /** For value questions: whether the key was confirmed by execution. */
  keyVerified?: boolean;
}

/** Build-mode state of a step (07-guided-build-spec.md §6). */
export interface BuildStepState {
  goal: string;
  concept: { name: string; idea: string };
  interface: string[];
  phase: GuidedBuildStep["phase"];
  help: HelpRung;
  /** The learner's file when the step opened; Check refuses an unchanged file. */
  startContent?: string;
  /** 0-based line in the learner's file where the step goes, refreshed on activation and each check. */
  line?: number;
  outcome?: StepOutcome;
  lastCheck?: GuidedBuildStep["check"];
  /** The verify command passed on this step's files, so Next skips the checkpoint run. */
  verified?: boolean;
  /** Probe expressions; `expected` is set only from running the hidden solution (07 §7.2). */
  probes: Array<{ expression: string; expected?: string }>;
}

export interface StagedPiece extends DraftPiece {
  /** Diff of this piece against the file with all earlier pieces applied. */
  diff: string;
  contract: ExplainabilityContract;
  question?: Question;
  /** L2 scaffold; empty when the piece has no structure worth showing. */
  skeleton: string;
  /** L3 scaffold; undefined when no line is worth blanking. */
  fillIn?: FillIn;
  attempts: Attempt[];
  level: RevealLevel;
  state: PieceState;
  changeId?: string;
  /** Which solution this piece came from; hunks only combine within one generation. */
  generation: number;
  /** Build mode only. */
  build?: BuildStepState;
  /** Write it myself: the learner's whole-file version (LF), the file it was written against, and whether its trial passed. */
  own?: { content: string; base: string; passed: boolean };
}

export interface StagedFileRecord {
  originalContent: string;
  stagedContent: string;
  eol: "\n" | "\r\n";
  existed: boolean;
}

export interface StagedSession {
  sessionId: string;
  taskId: string;
  workspaceId: string;
  goal: string;
  mode: RevealMode;
  provider: string;
  /** Files of the current generation's solution. */
  files: Map<string, StagedFileRecord>;
  /** Bumped by each regeneration (spec §10). */
  generation: number;
  pieces: StagedPiece[];
  cursor: number;
  status: GuidedSessionStatus;
  /** Shared by preparation and in-session grading (spec §12). */
  budget: TaskBudget;
  /** Set when the budget runs out mid-session: remaining pieces are revealed directly (§16). */
  fastForward: boolean;
  verification?: GuidedVerification;
  keyCheck?: GuidedKeyCheck;
  /** Build mode: whether checks may run code (asked once per session). */
  probes?: GuidedProbeState;
  /** Write it myself is possible: the host can run trials and has a verify command. */
  ownCodeEnabled: boolean;
  message?: string;
  createdAt: string;
}

/** Bump when `StagedSession` changes shape; older snapshots are then refused, not migrated. */
export const SNAPSHOT_VERSION = 1;

/**
 * JSON-safe copy of a staged session, including hidden code (spec §13 P1).
 * The host stores it only in per-workspace extension storage, never in the
 * workspace and never synced.
 */
export interface SessionSnapshot {
  version: typeof SNAPSHOT_VERSION;
  savedAt: string;
  session: Omit<StagedSession, "files"> & { files: Array<[string, StagedFileRecord]> };
}

const QUESTIONING_LEVELS: readonly RevealLevel[] = ["L0", "L1", "L2"];

/**
 * Write it myself is offered on unapplied checkpoint pieces while the host
 * can run trials: before the reveal, or again after an earlier own version.
 */
export function canSubmitOwn(session: StagedSession, piece: StagedPiece): boolean {
  return session.ownCodeEnabled && piece.checkpoint && piece.state !== "applied"
    && (piece.level !== "L4" || piece.own !== undefined);
}

function questionView(question: Question): GuidedQuestionView {
  switch (question.type) {
    case "predict-choice":
    case "locate":
      return { type: question.type, prompt: question.prompt, choices: [...question.choices] };
    case "order":
      return { type: question.type, prompt: question.prompt, items: question.shown.map((i) => question.items[i]) };
    default:
      return { type: question.type, prompt: question.prompt };
  }
}

/**
 * In-memory store for staged sessions (06-guided-reveal-spec.md §9).
 *
 * Staged code never leaves this class except through `toView`, which adds
 * each scaffold only at its level (L2 skeleton, L3 fill-in, L4 diff), and
 * through the apply path once the user applies a revealed piece.
 */
export class StagingVault {
  private readonly sessions = new Map<string, StagedSession>();

  public put(session: StagedSession): void {
    this.sessions.set(session.sessionId, session);
  }

  public get(sessionId: string): StagedSession | undefined {
    return this.sessions.get(sessionId);
  }

  public delete(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** A deep copy for saving; undefined for unknown or finished sessions, which hold nothing worth resuming. */
  public snapshot(sessionId: string): SessionSnapshot | undefined {
    const session = this.sessions.get(sessionId);
    if (!session || session.status === "complete" || session.status === "abandoned") return undefined;
    const { files, ...rest } = session;
    return structuredClone({
      version: SNAPSHOT_VERSION,
      savedAt: new Date().toISOString(),
      session: { ...rest, files: [...files.entries()] },
    });
  }

  /**
   * Loads a saved session. Returns undefined for a snapshot from another
   * version or one that is malformed, so a bad file never breaks the host.
   */
  public restore(snapshot: unknown): StagedSession | undefined {
    if (!isSnapshot(snapshot)) return undefined;
    const { files, ...rest } = structuredClone(snapshot.session);
    const session: StagedSession = { ...rest, files: new Map(files) };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  /** Drops all staged code for a session, keeping only what the view needs. */
  public discard(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.files.clear();
    session.verification = undefined;
    for (const piece of session.pieces) {
      if (piece.state !== "applied") {
        piece.hunks = [];
        piece.diff = "";
        piece.skeleton = "";
        piece.fillIn = undefined;
        piece.question = undefined;
        piece.own = undefined;
      }
    }
  }

  public toView(sessionId: string): GuidedSessionView {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown guided session: ${sessionId}`);

    const view: GuidedSessionView = {
      sessionId: session.sessionId,
      goal: session.goal,
      mode: session.mode,
      status: session.status,
      provider: session.provider,
      pieces: session.pieces.map((p) => ({
        id: p.id, order: p.order, title: p.title, file: p.file, state: p.state, checkpoint: p.checkpoint,
        ...(p.build?.outcome ? { outcome: p.build.outcome } : {}),
      })),
      message: session.message,
      ...(session.verification ? { verification: { ...session.verification } } : {}),
      ...(session.keyCheck && session.status === "ready" ? { keyCheck: { ...session.keyCheck } } : {}),
      ...(session.probes && session.status !== "complete" && session.status !== "abandoned" ? { probes: { ...session.probes } } : {}),
    };

    const piece = session.status === "active" && !session.verification ? session.pieces[session.cursor] : undefined;
    if (piece?.build) {
      view.build = buildStepView(piece, piece.build);
    } else if (piece) {
      const lastAttempt = piece.attempts.at(-1);
      const question = piece.question;
      const asking = question !== undefined && QUESTIONING_LEVELS.includes(piece.level);
      view.current = {
        pieceId: piece.id,
        title: piece.title,
        file: piece.file,
        level: piece.level,
        ...(canSubmitOwn(session, piece) ? { canWriteMyself: true } : {}),
        ...(piece.level === "L4" && piece.own?.passed ? { ownVersionPassed: true } : {}),
        ...(asking ? { question: questionView(question) } : {}),
        ...(question && piece.level !== "L0" && piece.level !== "L4" ? { hint: question.hint } : {}),
        ...(piece.level === "L2" ? { skeleton: piece.skeleton } : {}),
        ...(piece.level === "L3" && piece.fillIn
          ? { fillIn: { lines: [...piece.fillIn.lines], blanks: piece.fillIn.answers.length } }
          : {}),
        ...(lastAttempt ? { feedback: feedbackView(lastAttempt) } : {}),
        ...(piece.level === "L4" ? { reveal: revealView(piece) } : {}),
      };
    }

    if (session.status === "complete") {
      const questioned = session.pieces.filter((p) => p.attempts.length > 0 || p.question);
      view.summary = {
        applied: session.pieces.filter((p) => p.state === "applied").length,
        total: session.pieces.length,
        questionsAsked: questioned.length,
        correctFirstTry: questioned.filter((p) => p.attempts[0]?.grade === "correct").length,
        ...(session.mode === "build" ? buildSummary(session.pieces) : {}),
      };
    }
    return view;
  }
}

function feedbackView(attempt: Attempt): NonNullable<GuidedBuildStep["feedback"]> {
  return {
    grade: attempt.grade,
    message: attempt.message,
    ...(attempt.disputable && !attempt.disputed ? { disputable: true } : {}),
    ...(attempt.keyVerified !== undefined ? { keyVerified: attempt.keyVerified } : {}),
  };
}

function revealView(piece: StagedPiece): NonNullable<GuidedBuildStep["reveal"]> {
  return {
    diff: piece.diff,
    whyStack: { ...piece.contract.whyStack },
    concepts: piece.contract.concepts.map((c) => c.name),
    risks: piece.contract.risks.map((r) => `${r.severity}: ${r.description}`),
    verification: piece.contract.verification.map((v) => v.instruction),
  };
}

/** H1 when the step has no priming question: a question about the goal, never about code. */
export const GENERIC_STEP_HINT = "Which input from the goal is the tricky one? Write the code for just that case first, then check.";

const RUNGS: readonly HelpRung[] = ["H0", "H1", "H2", "H3", "H4", "H5"];
const atRung = (help: HelpRung, rung: HelpRung) => RUNGS.indexOf(help) >= RUNGS.indexOf(rung);

/**
 * A Build step as the learner sees it (07 §6, §8). Each help rung adds only
 * its own field: H1 hint, H2 concept, H3 skeleton, H4 fill-in, H5 the full
 * piece. Once the step is done, the learner has built or seen it, so
 * CoachELA's version and Why Stack are shown for comparison.
 */
function buildStepView(piece: StagedPiece, build: BuildStepState): GuidedBuildStep {
  const lastAttempt = piece.attempts.at(-1);
  const done = build.phase === "done";
  // A wrong priming answer shows the hint, as at L1 in spec 06.
  const primedHint = build.phase === "priming" && lastAttempt !== undefined;
  return {
    pieceId: piece.id,
    title: piece.title,
    file: piece.file,
    goal: build.goal,
    interface: [...build.interface],
    ...(build.line !== undefined ? { line: build.line } : {}),
    phase: build.phase,
    ...(build.outcome ? { outcome: build.outcome } : {}),
    ...(build.phase === "priming" && piece.question ? { question: questionView(piece.question) } : {}),
    ...(lastAttempt ? { feedback: feedbackView(lastAttempt) } : {}),
    help: build.help,
    ...(!done && (atRung(build.help, "H1") || primedHint) ? { hint: piece.question?.hint ?? GENERIC_STEP_HINT } : {}),
    ...(atRung(build.help, "H2") && build.concept.idea ? { concept: { ...build.concept } } : {}),
    ...(!done && build.help === "H3" && piece.skeleton ? { skeleton: piece.skeleton } : {}),
    ...(!done && build.help === "H4" && piece.fillIn ? { fillIn: { lines: [...piece.fillIn.lines], blanks: piece.fillIn.answers.length } } : {}),
    ...(done || build.help === "H5" ? { reveal: revealView(piece) } : {}),
    ...(build.lastCheck ? { check: { ...build.lastCheck, ...(build.lastCheck.failing ? { failing: { ...build.lastCheck.failing } } : {}) } } : {}),
  };
}

/** Built / built with help / shown, and the share of changed lines the learner wrote (07 §10). */
function buildSummary(pieces: readonly StagedPiece[]): Partial<NonNullable<GuidedSessionView["summary"]>> {
  const count = (outcome: StepOutcome) => pieces.filter((p) => p.build?.outcome === outcome).length;
  const lines = (p: StagedPiece) => addedLines(p.diff).length;
  return {
    built: count("built"),
    builtWithHelp: count("built-with-help"),
    shown: count("shown"),
    linesWritten: pieces.filter((p) => p.build?.outcome === "built" || p.build?.outcome === "built-with-help").reduce((n, p) => n + lines(p), 0),
    linesTotal: pieces.reduce((n, p) => n + lines(p), 0),
  };
}

function isSnapshot(value: unknown): value is SessionSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const snap = value as Partial<SessionSnapshot>;
  const s = snap.session;
  return snap.version === SNAPSHOT_VERSION
    && typeof s === "object" && s !== null
    && typeof s.sessionId === "string"
    && Array.isArray(s.files) && s.files.every((f) => Array.isArray(f) && typeof f[0] === "string")
    && Array.isArray(s.pieces)
    && typeof s.cursor === "number"
    && typeof s.budget === "object" && s.budget !== null;
}
