import type {
  AgentResult,
  AnswerGrade,
  ExplainabilityContract,
  GuidedAction,
  GuidedSessionView,
  RevealMode,
  TaskBudget,
} from "@codedrona/contracts";
import { createDefaultBudget, isBudgetExceeded } from "@codedrona/contracts";
import { ContractValidator } from "@codedrona/explainability";
import type { LLMProviderGateway } from "../provider.js";
import { buildUnifiedDiff, changedLineRange } from "../diff.js";
import { IntentAgent } from "../agents/intent-agent.js";
import { RepositoryAnalystAgent, type WorkspaceContext } from "../agents/repository-analyst-agent.js";
import { ExplainabilityAgent } from "../agents/explainability-agent.js";
import { ReviewerAgent } from "../agents/reviewer-agent.js";
import { PrivacyGuardAgent } from "../agents/privacy-guard.js";
import { SolutionAgent } from "../agents/solution-agent.js";
import { QuestionAgent, type ChoiceQuestion } from "../agents/question-agent.js";
import { PromptInjectionDefense } from "../prompt-injection-defense.js";
import { applyHunks, normalizeEol, restoreEol, type Hunk } from "./hunks.js";
import { checkCoverage, decompose } from "./decomposer.js";
import { canHint, initialLevel, nextLevel } from "./reveal-policy.js";
import { StagingVault, type StagedFileRecord, type StagedPiece, type StagedSession } from "./staging-vault.js";

/** Most relevant files sent to the Solution Agent. */
const MAX_CONTEXT_FILES = 6;
/** Per-piece model calls run at most this many at once. */
const PIECE_CONCURRENCY = 4;
/** Explanation retries after the first attempt (same rule as the orchestrator). */
const MAX_EXPLAIN_RETRIES = 2;

export interface PieceApplyRequest {
  sessionId: string;
  pieceId: string;
  title: string;
  file: string;
  /** Complete new file content, in the file's original line-ending style. */
  newContent: string;
  contract: ExplainabilityContract;
  /** 0-based line range of the piece in the new content, for the Knowledge Anchor. */
  range: { startLine: number; endLine: number };
}

export interface GuidedLearningEvent {
  kind: "seen" | "predicted";
  sessionId: string;
  pieceId: string;
  conceptIds: string[];
  grade?: AnswerGrade;
}

/** Host adapters. The engine never touches the filesystem itself. */
export interface GuidedHooks {
  /** Current content of a workspace file (including unsaved edits), or undefined if it does not exist. */
  readFile(path: string): Promise<string | undefined>;
  /** Writes a revealed piece. Called only after the user chose Apply. */
  applyPiece(request: PieceApplyRequest): Promise<{ applied: boolean; changeId?: string; summary: string }>;
  onLearningEvent?(event: GuidedLearningEvent): void;
  onProgress?(stage: string): void;
}

export type PrepareResult =
  | { ok: true; view: GuidedSessionView; budget: TaskBudget }
  | { ok: false; reason: string; budget: TaskBudget };

/**
 * Guided reveal engine (06-guided-reveal-spec.md, rollout R1).
 *
 * `prepare` generates the whole solution, splits it into pieces, explains,
 * validates, and reviews every piece, and writes questions, all before the
 * user sees anything. `act` then moves the session forward one user action
 * at a time. Nothing is written to the workspace except through
 * `hooks.applyPiece` after an explicit Apply.
 */
export class GuidedRevealEngine {
  private readonly solution: SolutionAgent;
  private readonly explainer: ExplainabilityAgent;
  private readonly questioner: QuestionAgent;
  private readonly intent = new IntentAgent();
  private readonly analyst = new RepositoryAnalystAgent();
  private readonly reviewer = new ReviewerAgent();
  private readonly privacyGuard = new PrivacyGuardAgent();
  private readonly injectionDefense = new PromptInjectionDefense();
  private readonly validator = new ContractValidator();

  constructor(
    private readonly provider: LLMProviderGateway,
    private readonly hooks: GuidedHooks,
    private readonly vault: StagingVault = new StagingVault()
  ) {
    this.solution = new SolutionAgent(provider);
    this.explainer = new ExplainabilityAgent(provider);
    this.questioner = new QuestionAgent(provider);
  }

  public getView(sessionId: string): GuidedSessionView {
    return this.vault.toView(sessionId);
  }

  public async prepare(params: {
    rawPrompt: string;
    workspaceContext: WorkspaceContext;
    mode: RevealMode;
    budget?: Partial<Omit<TaskBudget, "usedTokens" | "usedCalls" | "startedAt">>;
  }): Promise<PrepareResult> {
    const budget = createDefaultBudget(params.budget);
    const taskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const sessionId = `session-${taskId}`;
    const ctx = { workspaceId: params.workspaceContext.workspaceId, taskId };
    const fail = (reason: string): PrepareResult => ({ ok: false, reason, budget });

    try {
      // ── Context ────────────────────────────────────────────────────────────
      this.hooks.onProgress?.("Reading the workspace…");
      const files = new Map<string, string>();
      for (const [path, content] of params.workspaceContext.files) {
        files.set(path, this.injectionDefense.scan(content).sanitized);
      }
      const workspace: WorkspaceContext = { ...params.workspaceContext, files };

      const intent = (await this.intent.run({ rawPrompt: params.rawPrompt, activeFileUri: ctx.workspaceId }, ctx)).value!;
      const contextPack = (await this.analyst.run({ intent, context: workspace }, ctx)).value!;

      const relevant = new Map<string, string>();
      const eols = new Map<string, "\n" | "\r\n">();
      for (const path of contextPack.relevantFiles.slice(0, MAX_CONTEXT_FILES)) {
        const raw = files.get(path);
        if (raw === undefined) continue;
        const { text, eol } = normalizeEol(raw);
        relevant.set(path, text);
        eols.set(path, eol);
      }

      const scan = this.privacyGuard.scan([params.rawPrompt, ...relevant.values()].join("\n"));
      if (scan.blocked || scan.redactionsCount > 0) {
        return fail(`PrivacyGuard blocked the request because it contains sensitive material (${scan.redactedCategories.join(", ")}). Remove or relocate it before retrying.`);
      }

      // ── Solution ───────────────────────────────────────────────────────────
      this.hooks.onProgress?.("Writing the complete solution…");
      this.checkBudget(budget);
      const solutionResult = await this.solution.run({
        userRequest: params.rawPrompt,
        relevantFiles: relevant,
        workspacePaths: [...files.keys()],
        conventions: contextPack.detectedConventions,
      }, ctx);
      this.charge(budget, solutionResult);
      const solution = solutionResult.value!;

      const defaultEol = eols.values().next().value ?? "\n";
      const stagedFiles = new Map<string, StagedFileRecord>(solution.files.map((f) => [f.path, {
        originalContent: f.originalContent,
        stagedContent: f.stagedContent,
        eol: eols.get(f.path) ?? defaultEol,
        existed: files.has(f.path),
      }]));

      // ── Decompose ──────────────────────────────────────────────────────────
      this.hooks.onProgress?.("Splitting the solution into pieces…");
      const drafts = decompose(solution.files);
      if (drafts.length === 0 || !checkCoverage(solution.files, drafts)) {
        return fail("The solution could not be split into pieces that cover every change exactly once.");
      }

      const appliedByFile = new Map<string, Hunk[]>();
      const withDiffs = drafts.map((draft) => {
        const file = stagedFiles.get(draft.file)!;
        const applied = appliedByFile.get(draft.file) ?? [];
        const before = applyHunks(file.originalContent, applied);
        const after = applyHunks(file.originalContent, [...applied, ...draft.hunks]);
        appliedByFile.set(draft.file, [...applied, ...draft.hunks]);
        return { draft, after, diff: buildUnifiedDiff(before, after, draft.file, 3) };
      });

      // ── Explain, validate, review each piece ──────────────────────────────
      this.hooks.onProgress?.(`Explaining ${drafts.length} piece(s)…`);
      const explained = await mapLimit(withDiffs, PIECE_CONCURRENCY, async ({ draft, after, diff }) => {
        const block = {
          id: draft.id,
          title: draft.title,
          targetFile: draft.file,
          description: draft.title,
          dependsOn: draft.dependsOn,
          estimatedComplexity: "small" as const,
        };
        const patch = { blockId: draft.id, targetFile: draft.file, newContent: after, diffPreview: diff, assumptions: solution.assumptions };
        let errors: string[] = [];
        for (let attempt = 0; attempt <= MAX_EXPLAIN_RETRIES; attempt++) {
          this.checkBudget(budget);
          const result = await this.explainer.run({ intent, block, patch, contextPack, taskId, previousErrors: errors }, ctx);
          this.charge(budget, result);
          const contract = result.value!;
          const validation = this.validator.validate(contract);
          if (!validation.isValid) {
            errors = validation.errors;
            continue;
          }
          const review = (await this.reviewer.run({ patch, contract }, ctx)).value!;
          if (!review.approved) {
            throw new Error(`Piece "${draft.title}" was rejected by review: ${review.overallAssessment}`);
          }
          return { draft, diff, contract };
        }
        throw new Error(`Piece "${draft.title}" has no valid explanation after ${MAX_EXPLAIN_RETRIES + 1} attempts: ${errors.join("; ")}`);
      });

      // ── Questions (Teach mode) ─────────────────────────────────────────────
      let questions: Array<ChoiceQuestion | undefined> = explained.map(() => undefined);
      if (params.mode === "teach") {
        this.hooks.onProgress?.("Preparing questions…");
        questions = await mapLimit(explained, PIECE_CONCURRENCY, async ({ draft, diff, contract }) => {
          // Spec §16: a missing question means the piece is revealed directly.
          if (isBudgetExceeded(budget)) return undefined;
          try {
            const result = await this.questioner.run(
              { pieceId: draft.id, pieceOrder: draft.order, title: draft.title, file: draft.file, diff, contract },
              ctx
            );
            this.charge(budget, result);
            return result.value;
          } catch {
            return undefined;
          }
        });
      }

      const pieces: StagedPiece[] = explained.map(({ draft, diff, contract }, index) => ({
        ...draft,
        diff,
        contract,
        question: questions[index],
        attempts: [],
        level: initialLevel(params.mode, questions[index] !== undefined),
        state: "hidden",
      }));

      this.vault.put({
        sessionId,
        taskId,
        workspaceId: ctx.workspaceId,
        goal: params.rawPrompt,
        mode: params.mode,
        provider: this.provider.name,
        files: stagedFiles,
        pieces,
        cursor: 0,
        status: "ready",
        createdAt: new Date().toISOString(),
      });
      return { ok: true, view: this.vault.toView(sessionId), budget };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }

  public async act(sessionId: string, action: GuidedAction): Promise<GuidedSessionView> {
    const session = this.vault.get(sessionId);
    if (!session) throw new Error(`Unknown guided session: ${sessionId}`);

    if (action.type === "abandon") {
      if (session.status === "ready" || session.status === "active" || session.status === "stale") {
        session.status = "abandoned";
        session.message = "Session abandoned. Pieces you already applied stay in your files.";
        this.vault.discard(sessionId);
      }
      return this.vault.toView(sessionId);
    }

    if (action.type === "start") {
      if (session.status === "ready") {
        session.status = "active";
        session.cursor = 0;
        this.activate(session);
      }
      return this.vault.toView(sessionId);
    }

    // Every other action targets the current piece of an active session; stale clicks are ignored.
    const piece = session.status === "active" ? session.pieces[session.cursor] : undefined;
    if (!piece || piece.id !== action.pieceId) return this.vault.toView(sessionId);

    switch (action.type) {
      case "answer": {
        const question = piece.question;
        if (!question || piece.level === "L4") break;
        if (!Number.isInteger(action.choiceIndex) || action.choiceIndex < 0 || action.choiceIndex >= question.choices.length) break;
        const correct = action.choiceIndex === question.answerIndex;
        const next = nextLevel(piece.level, correct ? "answer-correct" : "answer-incorrect");
        const answerText = question.choices[question.answerIndex];
        piece.attempts.push({
          answer: question.choices[action.choiceIndex],
          grade: correct ? "correct" : "incorrect",
          message: correct
            ? `Correct. ${question.explanation}`
            : next === "L4"
              ? `Not quite. The answer is "${answerText}". ${question.explanation}`
              : "Not quite. Read the hint and try again.",
          at: new Date().toISOString(),
        });
        this.hooks.onLearningEvent?.({
          kind: "predicted",
          sessionId,
          pieceId: piece.id,
          conceptIds: question.conceptIds,
          grade: correct ? "correct" : "incorrect",
        });
        this.setLevel(piece, next);
        break;
      }
      case "hint": {
        if (piece.question && canHint(piece.level)) this.setLevel(piece, nextLevel(piece.level, "hint"));
        break;
      }
      case "reveal":
      case "skip": {
        if (piece.level === "L4") break;
        if (piece.question) {
          const answerText = piece.question.choices[piece.question.answerIndex];
          piece.attempts.push({
            answer: "",
            grade: "skipped",
            message: `The answer was "${answerText}". ${piece.question.explanation}`,
            at: new Date().toISOString(),
          });
        }
        this.setLevel(piece, nextLevel(piece.level, action.type));
        break;
      }
      case "apply": {
        if (piece.state !== "revealed") break;
        await this.applyCurrent(session, piece);
        break;
      }
    }
    return this.vault.toView(sessionId);
  }

  private async applyCurrent(session: StagedSession, piece: StagedPiece): Promise<void> {
    const file = session.files.get(piece.file);
    if (!file) throw new Error(`No staged content for ${piece.file}`);

    const applied = session.pieces
      .filter((p) => p.file === piece.file && p.state === "applied")
      .flatMap((p) => p.hunks);
    const expectedBefore = applyHunks(file.originalContent, applied);
    const current = await this.hooks.readFile(piece.file);
    const currentNormalized = current === undefined ? undefined : normalizeEol(current).text;
    const unchanged = currentNormalized === undefined
      ? !file.existed && expectedBefore === ""
      : currentNormalized === expectedBefore;
    if (!unchanged) {
      session.status = "stale";
      session.message = `${piece.file} changed since the solution was generated, so the remaining pieces no longer fit. Abandon this session and start a new task to continue from your current code.`;
      return;
    }

    const after = applyHunks(file.originalContent, [...applied, ...piece.hunks]);
    const result = await this.hooks.applyPiece({
      sessionId: session.sessionId,
      pieceId: piece.id,
      title: piece.title,
      file: piece.file,
      newContent: restoreEol(after, file.eol),
      contract: piece.contract,
      range: changedLineRange(expectedBefore, after),
    });
    if (!result.applied) {
      session.message = result.summary || `Could not apply "${piece.title}".`;
      return;
    }

    piece.state = "applied";
    piece.changeId = result.changeId;
    session.message = undefined;
    session.cursor++;
    if (session.cursor >= session.pieces.length) {
      session.status = "complete";
      session.message = "All pieces applied.";
      this.vault.discard(session.sessionId);
    } else {
      this.activate(session);
    }
  }

  private activate(session: StagedSession): void {
    const piece = session.pieces[session.cursor];
    if (!piece) return;
    this.setLevel(piece, piece.level);
    if (piece.state === "questioning" && piece.question) {
      this.hooks.onLearningEvent?.({
        kind: "seen",
        sessionId: session.sessionId,
        pieceId: piece.id,
        conceptIds: piece.question.conceptIds,
      });
    }
  }

  private setLevel(piece: StagedPiece, level: StagedPiece["level"]): void {
    piece.level = level;
    piece.state = level === "L4" ? "revealed" : "questioning";
  }

  private checkBudget(budget: TaskBudget): void {
    if (isBudgetExceeded(budget)) {
      throw new Error(`Task budget exceeded: ${budget.usedTokens} tokens, ${budget.usedCalls} calls`);
    }
  }

  private charge(budget: TaskBudget, result: AgentResult<unknown>): void {
    budget.usedCalls += 1;
    budget.usedTokens += result.trace.tokensUsed ?? 0;
  }
}

/** Maps items with at most `limit` promises in flight, preserving order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}
