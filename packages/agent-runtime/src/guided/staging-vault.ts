import type {
  AnswerGrade,
  ExplainabilityContract,
  GuidedSessionStatus,
  GuidedSessionView,
  PieceState,
  RevealLevel,
  RevealMode,
} from "@codedrona/contracts";
import type { ChoiceQuestion } from "../agents/question-agent.js";
import type { DraftPiece } from "./decomposer.js";

export interface Attempt {
  answer: string;
  grade: AnswerGrade;
  message: string;
  at: string;
}

export interface StagedPiece extends DraftPiece {
  /** Diff of this piece against the file with all earlier pieces applied. */
  diff: string;
  contract: ExplainabilityContract;
  question?: ChoiceQuestion;
  attempts: Attempt[];
  level: RevealLevel;
  state: PieceState;
  changeId?: string;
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
  files: Map<string, StagedFileRecord>;
  pieces: StagedPiece[];
  cursor: number;
  status: GuidedSessionStatus;
  message?: string;
  createdAt: string;
}

/**
 * In-memory store for staged sessions (06-guided-reveal-spec.md §9).
 *
 * Staged code never leaves this class except through `toView`, which only
 * includes a piece's diff once the piece reaches L4, and through the apply
 * path once the user applies a revealed piece.
 */
export class StagingVault {
  private readonly sessions = new Map<string, StagedSession>();

  public put(session: StagedSession): void {
    this.sessions.set(session.sessionId, session);
  }

  public get(sessionId: string): StagedSession | undefined {
    return this.sessions.get(sessionId);
  }

  /** Drops all staged code for a session, keeping only what the view needs. */
  public discard(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.files.clear();
    for (const piece of session.pieces) {
      if (piece.state !== "applied") {
        piece.hunks = [];
        piece.diff = "";
        piece.question = undefined;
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
      pieces: session.pieces.map((p) => ({ id: p.id, order: p.order, title: p.title, file: p.file, state: p.state })),
      message: session.message,
    };

    const piece = session.status === "active" ? session.pieces[session.cursor] : undefined;
    if (piece) {
      const lastAttempt = piece.attempts.at(-1);
      const questioning = piece.level !== "L4" && piece.question !== undefined;
      view.current = {
        pieceId: piece.id,
        title: piece.title,
        file: piece.file,
        level: piece.level,
        ...(questioning ? { question: { prompt: piece.question!.prompt, choices: [...piece.question!.choices] } } : {}),
        ...(piece.level === "L1" && piece.question ? { hint: piece.question.hint } : {}),
        ...(lastAttempt ? { feedback: { grade: lastAttempt.grade, message: lastAttempt.message } } : {}),
        ...(piece.level === "L4"
          ? {
              reveal: {
                diff: piece.diff,
                whyStack: { ...piece.contract.whyStack },
                concepts: piece.contract.concepts.map((c) => c.name),
                risks: piece.contract.risks.map((r) => `${r.severity}: ${r.description}`),
                verification: piece.contract.verification.map((v) => v.instruction),
              },
            }
          : {}),
      };
    }

    if (session.status === "complete") {
      const questioned = session.pieces.filter((p) => p.question);
      view.summary = {
        applied: session.pieces.filter((p) => p.state === "applied").length,
        total: session.pieces.length,
        questionsAsked: questioned.length,
        correctFirstTry: questioned.filter((p) => p.attempts[0]?.grade === "correct").length,
      };
    }
    return view;
  }
}
