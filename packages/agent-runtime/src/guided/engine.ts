import type {
  AgentResult,
  AnswerGrade,
  ExplainabilityContract,
  GuidedAction,
  GuidedAnswer,
  GuidedSessionView,
  QuestionType,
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
import { QuestionAgent, allowedQuestionTypes, leaksCode, type Question } from "../agents/question-agent.js";
import { AnswerGraderAgent, type ModelGrade } from "../agents/answer-grader.js";
import { DecomposerAgent } from "../agents/decomposer-agent.js";
import { GoalAgent, type StepGoal } from "../agents/goal-agent.js";
import { ProbeAgent } from "../agents/probe-agent.js";
import { interfaceOf } from "./build-steps.js";
import { addedLines } from "./scaffolds.js";
import { PromptInjectionDefense } from "../prompt-injection-defense.js";
import { applyHunks, normalizeEol, restoreEol, type Hunk } from "./hunks.js";
import { applyGrouping, checkCoverage, decompose, type DraftPiece, type StagedFileContent } from "./decomposer.js";
import { balancedNeedsQuestion, canHint, initialLevel, nextLevel, type ConceptEvidence, type RevealEvent } from "./reveal-policy.js";
import { buildFillIn, buildSkeleton } from "./scaffolds.js";
import { rebaseHunks } from "./rebase.js";
import { answersMatch, gradeChoice, gradeFillIn, gradeOrder, gradeValue, sameCode } from "./graders.js";
import { StagingVault, canSubmitOwn, type BuildStepState, type StagedFileRecord, type StagedPiece, type StagedSession } from "./staging-vault.js";
import type { GuidedProbeState, ProbeResult, StepOutcome } from "@codedrona/contracts";

/** Most relevant files sent to the Solution Agent. */
const MAX_CONTEXT_FILES = 6;
/** Per-piece model calls run at most this many at once. */
const PIECE_CONCURRENCY = 4;
/** Explanation retries after the first attempt (spec §6.3). */
const MAX_EXPLAIN_RETRIES = 2;
/** Model grouping attempts before falling back to the mechanical pieces (spec §16). */
const MAX_GROUPING_ATTEMPTS = 2;
/** Verification output kept for the view. */
const MAX_VERIFY_OUTPUT = 4_000;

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

/** Learning evidence from a session (spec §11). */
export interface GuidedLearningEvent {
  kind: "seen" | "predicted" | "explained" | "modified" | "tested" | "misconception-detected";
  sessionId: string;
  pieceId: string;
  conceptIds: string[];
  grade?: AnswerGrade;
  /** For `misconception-detected`: the wrong belief the answer stated. */
  belief?: string;
}

/** A disputed model grade, logged as evaluation data (spec §7.2). */
export interface GradeDispute {
  sessionId: string;
  pieceId: string;
  question: string;
  answer: string;
  reason: string;
}

/** Host adapters. The engine never touches the filesystem or runs commands itself. */
export interface GuidedHooks {
  /** Current content of a workspace file (including unsaved edits), or undefined if it does not exist. */
  readFile(path: string): Promise<string | undefined>;
  /** Writes a revealed piece. Called only after the user chose Apply. */
  applyPiece(request: PieceApplyRequest): Promise<{ applied: boolean; changeId?: string; summary: string }>;
  /** What the learner knows about these concepts; enables Balanced mode decisions. */
  conceptEvidence?(conceptIds: readonly string[]): ConceptEvidence[];
  /** Current workspace context; enables Regenerate on a stale session (spec §10). */
  readWorkspace?(): Promise<WorkspaceContext>;
  /** Checkpoint verification. `run` is called only after the learner approved it. */
  verifier?: { command: string; run(): Promise<{ passed: boolean; output: string }> };
  /**
   * Write it myself: writes the learner's version of `file`, runs the verify
   * command, and restores the file. Called only after the learner approved it.
   * The content is the learner's own code, never staged code.
   */
  trial?(request: { file: string; content: string }): Promise<{ passed: boolean; output: string }>;
  /**
   * Answer-key check (spec §7.3): evaluates `expression` against `module` in a
   * temporary folder holding `files`, outside the workspace, and returns the
   * value as code would print it. Called only after the learner approved.
   */
  checkKey?(request: KeyCheckRequest): Promise<{ ok: true; value: string } | { ok: false; reason: string }>;
  /**
   * Build mode (07 §7.2): runs probe expressions. Used on the hidden solution
   * to find expected results and on the learner's files to check them, only
   * after the learner allowed checks to run code.
   */
  runProbes?(request: ProbeRunRequest): Promise<ProbeRunResult>;
  onLearningEvent?(event: GuidedLearningEvent): void;
  onDispute?(dispute: GradeDispute): void;
  onProgress?(stage: string): void;
}

export interface KeyCheckRequest {
  /** Workspace-relative path → content: the workspace overlaid with the solution as of the piece. */
  files: Map<string, string>;
  /** The piece's file, whose definitions the expression uses. */
  module: string;
  expression: string;
}

/** Several expressions against one module, in a temporary folder outside the workspace (07 §7.2). */
export interface ProbeRunRequest {
  files: Map<string, string>;
  module: string;
  expressions: readonly string[];
}

/** One printed result per expression: a value as code prints it, or `throws <ErrorName>`. */
export type ProbeRunResult = { ok: true; results: string[] } | { ok: false; reason: string };

/** Files whose steps can be probed by the host runner. */
export const PROBE_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".py"] as const;

export type PrepareResult =
  | { ok: true; view: GuidedSessionView; budget: TaskBudget }
  | { ok: false; reason: string; budget: TaskBudget };

interface GradeOutcome {
  grade: AnswerGrade;
  /** Full feedback, which may contain the answer key. */
  message: string;
  answerText: string;
  type: QuestionType;
  modelJudged: boolean;
  keyVerified?: boolean;
  misconception?: string;
}

/** Types whose feedback contains the answer key, so it is held back until L4. */
const KEYED_TYPES: readonly QuestionType[] = ["predict-choice", "locate", "predict-value", "order"];

/**
 * Guided reveal engine (06-guided-reveal-spec.md, rollouts R1–R2).
 *
 * `prepare` generates the whole solution, splits it into pieces, explains,
 * validates, and reviews every piece, and writes questions, all before the
 * user sees anything. `act` then moves the session forward one user action
 * at a time. Nothing is written to the workspace except through
 * `hooks.applyPiece` after an explicit Apply, and no command runs except
 * through `hooks.verifier` after an explicit Verify.
 */
export class GuidedRevealEngine {
  private readonly solution: SolutionAgent;
  private readonly explainer: ExplainabilityAgent;
  private readonly questioner: QuestionAgent;
  private readonly grader: AnswerGraderAgent;
  private readonly decomposer: DecomposerAgent;
  private readonly goals: GoalAgent;
  private readonly prober: ProbeAgent;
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
    this.grader = new AnswerGraderAgent(provider);
    this.decomposer = new DecomposerAgent(provider);
    this.goals = new GoalAgent(provider);
    this.prober = new ProbeAgent(provider);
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

    try {
      const staged = await this.stage({
        request: params.rawPrompt, workspace: params.workspaceContext, mode: params.mode, budget, ctx, generation: 0, orderOffset: 0,
      });
      if (!staged.ok) return { ok: false, reason: staged.reason, budget };
      this.vault.put({
        sessionId,
        taskId,
        workspaceId: ctx.workspaceId,
        goal: params.rawPrompt,
        mode: params.mode,
        provider: this.provider.name,
        files: staged.files,
        generation: 0,
        pieces: staged.pieces,
        cursor: 0,
        status: "ready",
        budget,
        fastForward: false,
        ownCodeEnabled: this.ownCodeEnabled(),
        ...keyCheckOffer(staged.pieces, Boolean(this.hooks.checkKey)),
        ...(params.mode === "build" ? { probes: probeOffer(staged.pieces, Boolean(this.hooks.runProbes)) } : {}),
        createdAt: new Date().toISOString(),
      });
      return { ok: true, view: this.vault.toView(sessionId), budget };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error), budget };
    }
  }

  /**
   * Generates a solution against `workspace` and turns it into validated,
   * questioned pieces (spec §6). Used by `prepare` and by regeneration.
   */
  private async stage(params: {
    request: string;
    workspace: WorkspaceContext;
    mode: RevealMode;
    budget: TaskBudget;
    ctx: { workspaceId: string; taskId: string };
    generation: number;
    orderOffset: number;
  }): Promise<{ ok: true; files: Map<string, StagedFileRecord>; pieces: StagedPiece[] } | { ok: false; reason: string }> {
    const { budget, ctx, generation } = params;
    const taskId = ctx.taskId;
    const fail = (reason: string) => ({ ok: false as const, reason });
    {
      // ── Context ────────────────────────────────────────────────────────────
      this.hooks.onProgress?.("Reading the workspace…");
      const files = new Map<string, string>();
      for (const [path, content] of params.workspace.files) {
        files.set(path, this.injectionDefense.scan(content).sanitized);
      }
      const workspace: WorkspaceContext = { ...params.workspace, files };

      const intent = (await this.intent.run({ rawPrompt: params.request, activeFileUri: ctx.workspaceId }, ctx)).value!;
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

      const scan = this.privacyGuard.scan([params.request, ...relevant.values()].join("\n"));
      if (scan.blocked || scan.redactionsCount > 0) {
        return fail(`PrivacyGuard blocked the request because it contains sensitive material (${scan.redactedCategories.join(", ")}). Remove or relocate it before retrying.`);
      }

      // ── Solution ───────────────────────────────────────────────────────────
      this.hooks.onProgress?.("Writing the complete solution…");
      this.checkBudget(budget);
      const solutionResult = await this.solution.run({
        userRequest: params.request,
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
      const mechanical = decompose(solution.files);
      if (mechanical.length === 0 || !checkCoverage(solution.files, mechanical)) {
        return fail("The solution could not be split into pieces that cover every change exactly once.");
      }
      const drafts = await this.regroup(params.request, solution.files, mechanical, budget, ctx);
      if (params.orderOffset > 0) renumber(drafts, generation, params.orderOffset);

      const appliedByFile = new Map<string, Hunk[]>();
      const withDiffs = drafts.map((draft) => {
        const file = stagedFiles.get(draft.file)!;
        const applied = appliedByFile.get(draft.file) ?? [];
        const withPiece = [...applied, ...draft.hunks];
        appliedByFile.set(draft.file, withPiece);
        const before = applyHunks(file.originalContent, applied);
        const after = applyHunks(file.originalContent, withPiece);
        return { draft, diff: buildUnifiedDiff(before, after, draft.file) };
      });

      // ── Explain, validate, review each piece ──────────────────────────────
      this.hooks.onProgress?.(`Explaining ${drafts.length} piece(s)…`);
      const explained = await mapLimit(withDiffs, PIECE_CONCURRENCY, async ({ draft, diff }) => {
        const change = { id: draft.id, title: draft.title, file: draft.file, diff, assumptions: solution.assumptions };
        let errors: string[] = [];
        for (let attempt = 0; attempt <= MAX_EXPLAIN_RETRIES; attempt++) {
          this.checkBudget(budget);
          const result = await this.explainer.run({ intent, change, contextPack, taskId, previousErrors: errors }, ctx);
          this.charge(budget, result);
          const contract = result.value!;
          const validation = this.validator.validate(contract);
          if (!validation.isValid) {
            errors = validation.errors;
            continue;
          }
          const review = (await this.reviewer.run({ file: draft.file, diff, contract }, ctx)).value!;
          if (!review.approved) {
            throw new Error(`Piece "${draft.title}" was rejected by review: ${review.overallAssessment}`);
          }
          return { draft, diff, contract };
        }
        throw new Error(`Piece "${draft.title}" has no valid explanation after ${MAX_EXPLAIN_RETRIES + 1} attempts: ${errors.join("; ")}`);
      });

      // ── Questions (Teach, and Balanced where concepts are weak) ───────────
      const wantsQuestion = explained.map(({ contract }) => this.needsQuestion(params.mode, contract));
      const changedFiles = [...stagedFiles.keys()];
      let questionedIndex = 0;
      const questionJobs = explained.map((piece, index) =>
        wantsQuestion[index] ? { ...piece, allowedTypes: allowedQuestionTypes(questionedIndex++, changedFiles.length) } : undefined
      );
      if (questionJobs.some(Boolean)) this.hooks.onProgress?.("Preparing questions…");
      const questions = await mapLimit(questionJobs, PIECE_CONCURRENCY, async (job): Promise<Question | undefined> => {
        // Spec §16: a missing question means the piece is revealed directly.
        if (!job || isBudgetExceeded(budget)) return undefined;
        try {
          const result = await this.questioner.run({
            pieceId: job.draft.id,
            pieceOrder: job.draft.order,
            title: job.draft.title,
            file: job.draft.file,
            diff: job.diff,
            contract: job.contract,
            allowedTypes: job.allowedTypes,
            changedFiles,
          }, ctx);
          this.charge(budget, result);
          return result.value;
        } catch {
          return undefined;
        }
      });

      // ── Build mode: goals and interfaces (07 §6) ──────────────────────────
      const goals = params.mode === "build" ? await this.stepGoals(explained, budget, ctx) : [];
      const probes = params.mode === "build" ? await this.stepProbes(explained, goals, budget, ctx) : [];

      const pieces: StagedPiece[] = explained.map(({ draft, diff, contract }, index) => ({
        ...draft,
        diff,
        contract,
        question: questions[index],
        skeleton: buildSkeleton(diff, draft.file),
        fillIn: buildFillIn(diff),
        attempts: [],
        // Build mode keeps the reveal level at L0; its help ladder decides what is shown.
        level: params.mode === "build" ? "L0" : initialLevel(params.mode, questions[index] !== undefined),
        state: "hidden",
        generation,
        ...(params.mode === "build"
          ? {
              build: {
                ...goals[index],
                interface: interfaceOf(diff, [
                  ...explained.filter((_, i) => i !== index).flatMap((p) => addedLines(p.diff)),
                  ...[...stagedFiles].filter(([path]) => path !== draft.file).map(([, f]) => f.stagedContent),
                ].join("\n")),
                phase: questions[index] ? "priming" : "writing",
                help: "H0",
                probes: probes[index].map((expression) => ({ expression })),
              },
            }
          : {}),
      }));
      return { ok: true, files: stagedFiles, pieces };
    }
  }

  /**
   * Loads a saved session into this engine's vault (spec §13 P1). The restored
   * session keeps its pieces, answers, and levels, with three exceptions:
   * a checkpoint run that was interrupted goes back to awaiting approval
   * (its process died with the old host, and commands need approval); the
   * budget timer restarts, since it pauses while waiting for the learner
   * (§12); and the provider is now this engine's.
   */
  public resume(snapshot: unknown): { ok: true; view: GuidedSessionView } | { ok: false; reason: string } {
    const session = this.vault.restore(snapshot);
    if (!session) return { ok: false, reason: "This saved session is from another CoachELA version or is damaged. Start a new task." };
    if (session.verification?.status === "running") {
      session.verification = { ...session.verification, status: "awaiting-approval", output: undefined };
    }
    if (session.verification && this.hooks.verifier) session.verification.command = this.hooks.verifier.command;
    if (session.keyCheck?.status === "running") session.keyCheck = { status: "available", count: session.keyCheck.count };
    if (session.keyCheck && !this.hooks.checkKey) session.keyCheck = undefined;
    session.ownCodeEnabled = this.ownCodeEnabled();
    session.budget.startedAt = Date.now();
    session.provider = this.provider.name;
    session.message = "Session resumed. If you edited these files since, pieces are placed by their surrounding code.";
    return { ok: true, view: this.vault.toView(session.sessionId) };
  }

  public async act(sessionId: string, action: GuidedAction): Promise<GuidedSessionView> {
    const session = this.vault.get(sessionId);
    if (!session) throw new Error(`Unknown guided session: ${sessionId}`);
    await this.dispatch(session, action);
    await this.openStep(session);
    return this.vault.toView(sessionId);
  }

  private async dispatch(session: StagedSession, action: GuidedAction): Promise<GuidedSessionView> {
    const sessionId = session.sessionId;

    switch (action.type) {
      case "abandon":
        if (session.status === "ready" || session.status === "active" || session.status === "stale" || session.status === "needs-attention") {
          session.status = "abandoned";
          session.message = "Session abandoned. Pieces you already applied stay in your files.";
          this.vault.discard(sessionId);
        }
        return this.vault.toView(sessionId);
      case "start":
        if (session.status === "ready") {
          session.status = "active";
          session.cursor = 0;
          this.activate(session);
        }
        return this.vault.toView(sessionId);
      case "verify":
        await this.verify(session);
        return this.vault.toView(sessionId);
      case "regenerate":
        await this.regenerate(session);
        return this.vault.toView(sessionId);
      case "check-keys":
        await this.checkKeys(session);
        return this.vault.toView(sessionId);
      case "allow-probes":
        await this.allowProbes(session);
        return this.vault.toView(sessionId);
      case "decline-probes":
        if (session.probes && session.probes.status === "needs-approval") {
          session.probes.status = "declined";
          session.message = "Checks will not run code. Your steps are compared with CoachELA's by text instead, so only a close match counts.";
        }
        return this.vault.toView(sessionId);
      case "skip-verify":
        if (session.verification && session.verification.status !== "running") {
          const kind = session.verification.kind;
          session.verification = undefined;
          session.status = "active";
          session.message = kind === "own-code" ? "Trial run cancelled. Your version was not checked."
            : kind === "build" ? "Check cancelled. Your step is still open."
            : "Verification skipped.";
          // Only a checkpoint run sits between two steps; cancelling the others returns to the same step.
          if (kind === "checkpoint") this.advance(session);
        }
        return this.vault.toView(sessionId);
    }

    // Every other action targets the current piece of an active session; stale clicks are ignored.
    const piece = session.status === "active" && !session.verification ? session.pieces[session.cursor] : undefined;
    if (!piece || piece.id !== action.pieceId) return this.vault.toView(sessionId);
    if (piece.build) {
      await this.actBuild(session, piece, piece.build, action);
      return this.vault.toView(sessionId);
    }

    switch (action.type) {
      case "answer": {
        if (piece.level === "L4") break;
        const outcome = await this.grade(session, piece, action.answer);
        if (!outcome) break;
        const event: RevealEvent = outcome.grade === "correct" ? "answer-correct" : outcome.grade === "partial" ? "answer-partial" : "answer-incorrect";
        const next = this.availableLevel(piece, nextLevel(piece.level, event, outcome.type));
        const holdKey = next !== "L4" && outcome.grade !== "correct" && KEYED_TYPES.includes(outcome.type);
        piece.attempts.push({
          answer: outcome.answerText,
          grade: outcome.grade,
          message: holdKey
            ? `${outcome.grade === "partial" ? "Partly right." : "Not quite."} Use the hint and try again.`
            : outcome.message,
          at: new Date().toISOString(),
          ...(outcome.modelJudged && outcome.grade === "incorrect" ? { disputable: true } : {}),
          ...(outcome.keyVerified !== undefined ? { keyVerified: outcome.keyVerified } : {}),
        });
        this.recordAnswer(session, piece, outcome);
        this.setLevel(piece, next);
        break;
      }
      case "hint":
        if (piece.question && canHint(piece.level)) this.setLevel(piece, this.availableLevel(piece, nextLevel(piece.level, "hint")));
        break;
      case "reveal":
      case "skip": {
        if (piece.level === "L4") break;
        if (piece.question) {
          piece.attempts.push({ answer: "", grade: "skipped", message: this.keyText(piece.question), at: new Date().toISOString() });
        }
        this.setLevel(piece, nextLevel(piece.level, action.type));
        break;
      }
      case "dispute": {
        const last = piece.attempts.at(-1);
        if (!last?.disputable || last.disputed) break;
        // Spec §7.2: a dispute downgrades the miss to partial, never the other way.
        last.disputed = true;
        last.grade = "partial";
        last.message = `${last.message} Your dispute was recorded, and this counts as partly right.`;
        this.hooks.onDispute?.({
          sessionId: session.sessionId,
          pieceId: piece.id,
          question: piece.question?.prompt ?? "fill-in",
          answer: last.answer,
          reason: last.message,
        });
        break;
      }
      case "apply":
        if (piece.state === "revealed") await this.applyCurrent(session, piece);
        break;
      case "submit-own":
        if (canSubmitOwn(session, piece) && action.content !== undefined) {
          await this.submitOwn(session, piece, action.content);
        }
        break;
      case "apply-own":
        if (piece.state === "revealed" && piece.own?.passed) await this.applyOwn(session, piece);
        break;
    }
    return this.vault.toView(sessionId);
  }

  // ── Preparation helpers ──────────────────────────────────────────────────

  /** Model-assisted grouping, accepted only through `applyGrouping`; otherwise the mechanical pieces. */
  private async regroup(
    goal: string,
    files: readonly StagedFileContent[],
    mechanical: DraftPiece[],
    budget: TaskBudget,
    ctx: { workspaceId: string; taskId: string }
  ): Promise<DraftPiece[]> {
    if (!this.provider.isLive || mechanical.length < 2) return mechanical;
    let errors: string[] = [];
    for (let attempt = 0; attempt < MAX_GROUPING_ATTEMPTS && !isBudgetExceeded(budget); attempt++) {
      try {
        const result = await this.decomposer.run({ goal, mechanical, previousErrors: errors }, ctx);
        this.charge(budget, result);
        const accepted = applyGrouping(files, mechanical, result.value!, (hunks, title) =>
          leaksCode(hunks.flatMap((h) => h.newLines.map((line) => `+${line}`)).join("\n"), [title])
        );
        if (accepted.ok && checkCoverage(files, accepted.pieces)) return accepted.pieces;
        errors = accepted.ok ? ["Pieces do not cover every hunk exactly once."] : accepted.errors;
      } catch (error) {
        errors = [error instanceof Error ? error.message : String(error)];
      }
    }
    return mechanical;
  }

  /** Probe expressions for steps in runnable languages (07 §7.2); none when the host cannot run them. */
  private async stepProbes(
    explained: ReadonlyArray<{ draft: DraftPiece; diff: string }>,
    goals: readonly StepGoal[],
    budget: TaskBudget,
    ctx: { workspaceId: string; taskId: string }
  ): Promise<string[][]> {
    if (!this.hooks.runProbes) return explained.map(() => []);
    this.hooks.onProgress?.("Preparing checks for your steps…");
    return mapLimit(explained.map((piece, i) => ({ ...piece, goal: goals[i] })), PIECE_CONCURRENCY, async ({ draft, diff, goal }) => {
      const ext = draft.file.slice(draft.file.lastIndexOf(".")).toLowerCase();
      if (!(PROBE_EXTENSIONS as readonly string[]).includes(ext) || isBudgetExceeded(budget)) return [];
      try {
        const result = await this.prober.run({ pieceId: draft.id, file: draft.file, goal: goal.goal, interface: interfaceOf(diff, diff), diff }, ctx);
        this.charge(budget, result);
        return result.value!;
      } catch {
        return [];
      }
    });
  }

  /**
   * Learner approved running code (07 §7.2): find each probe's expected
   * result by running the hidden solution as of its step, twice. A probe
   * that cannot run, or gives two different results, is dropped.
   */
  private async allowProbes(session: StagedSession): Promise<void> {
    const state = session.probes;
    if (!state || (state.status !== "needs-approval" && state.status !== "declined") || !this.hooks.runProbes) return;
    state.status = "running";
    await this.deriveExpected(session, session.pieces);
    const usable = session.pieces.filter((p) => p.build?.probes.some((probe) => probe.expected !== undefined)).length;
    session.probes = { status: usable > 0 ? "ready" : "unavailable", steps: usable };
    session.message = usable > 0
      ? `Checks are ready for ${usable} step(s): your code is run on the same calls as CoachELA's, and any version that behaves the same passes.`
      : "None of the checks could run, so your steps are compared with CoachELA's by text instead.";
  }

  private async deriveExpected(session: StagedSession, pieces: readonly StagedPiece[]): Promise<void> {
    const runProbes = this.hooks.runProbes!;
    const workspace = this.hooks.readWorkspace ? (await this.hooks.readWorkspace()).files : new Map<string, string>();
    for (const piece of pieces) {
      const build = piece.build;
      if (!build || build.outcome || build.probes.length === 0) continue;
      const files = new Map(workspace);
      for (const [path, content] of this.filesAtPiece(session, piece)) files.set(path, content);
      const request = { files, module: piece.file, expressions: build.probes.map((p) => p.expression) };
      const run = async () => {
        try {
          return await runProbes(request);
        } catch (error) {
          return { ok: false as const, reason: error instanceof Error ? error.message : String(error) };
        }
      };
      const first = await run();
      const second = first.ok ? await run() : first;
      build.probes = build.probes.flatMap((probe, i) =>
        first.ok && second.ok && first.results[i] === second.results[i] ? [{ expression: probe.expression, expected: first.results[i] }] : []
      );
    }
  }

  /** One goal per step; a failed or leaking goal falls back to the title and validated Why Stack (07 §6). */
  private async stepGoals(
    explained: ReadonlyArray<{ draft: DraftPiece; diff: string; contract: ExplainabilityContract }>,
    budget: TaskBudget,
    ctx: { workspaceId: string; taskId: string }
  ): Promise<StepGoal[]> {
    this.hooks.onProgress?.("Writing the step goals…");
    return mapLimit(explained, PIECE_CONCURRENCY, async ({ draft, diff, contract }) => {
      const concepts = contract.concepts.map((c) => c.name);
      if (!isBudgetExceeded(budget)) {
        try {
          const result = await this.goals.run({ pieceId: draft.id, title: draft.title, file: draft.file, diff, whyStack: contract.whyStack, concepts }, ctx);
          this.charge(budget, result);
          return result.value!;
        } catch {
          // Fall through to the deterministic goal.
        }
      }
      const idea = leaksCode(diff, [contract.whyStack.why]) ? "" : contract.whyStack.why;
      return { goal: draft.title, concept: { name: concepts[0] ?? draft.title, idea } };
    });
  }

  private needsQuestion(mode: RevealMode, contract: ExplainabilityContract): boolean {
    if (mode === "fast") return false;
    if (mode === "teach" || !this.hooks.conceptEvidence) return true;
    return balancedNeedsQuestion(this.hooks.conceptEvidence(contract.concepts.map((c) => c.id)));
  }

  // ── Grading ──────────────────────────────────────────────────────────────

  private async grade(session: StagedSession, piece: StagedPiece, answer: GuidedAnswer): Promise<GradeOutcome | undefined> {
    if (piece.level === "L3") {
      if (answer.kind !== "blanks" || !piece.fillIn) return undefined;
      const key = piece.fillIn.answers;
      const result = gradeFillIn(key, answer.values);
      const outcome: GradeOutcome = {
        grade: result.grade, message: result.reason, answerText: answer.values.join("\n"), type: "fill-in", modelJudged: false,
      };
      if (result.grade !== "correct" && result.nearMiss) {
        return this.withModelJudgment(session, piece, outcome, "Fill in the blanked lines.", key.join("\n"));
      }
      return outcome;
    }

    const question = piece.question;
    if (!question) return undefined;
    switch (question.type) {
      case "predict-choice":
      case "locate": {
        if (answer.kind !== "choice" || !Number.isInteger(answer.index) || answer.index < 0 || answer.index >= question.choices.length) return undefined;
        const result = gradeChoice(question, answer.index);
        return { grade: result.grade, message: result.reason, answerText: question.choices[answer.index], type: question.type, modelJudged: false };
      }
      case "order": {
        if (answer.kind !== "order") return undefined;
        const result = gradeOrder(question, answer.order);
        const answerText = answer.order.map((i) => question.items[question.shown[i]] ?? "?").join(" → ");
        return { grade: result.grade, message: result.reason, answerText, type: "order", modelJudged: false };
      }
      case "predict-value": {
        if (answer.kind !== "text" || !answer.text.trim()) return undefined;
        const result = gradeValue(question, answer.text);
        const outcome: GradeOutcome = {
          grade: result.grade, message: result.reason, answerText: answer.text, type: "predict-value",
          modelJudged: false, keyVerified: question.keyVerified,
        };
        if (result.grade !== "correct" && result.nearMiss) {
          return this.withModelJudgment(session, piece, outcome, question.prompt, question.answerKey);
        }
        return outcome;
      }
      case "explain": {
        if (answer.kind !== "text" || !answer.text.trim()) return undefined;
        const judged = await this.judge(session, piece, question.prompt, undefined, answer.text);
        return {
          grade: judged.grade, message: judged.reason, answerText: answer.text, type: "explain",
          modelJudged: true, misconception: judged.misconception,
        };
      }
    }
  }

  /** Near-miss: the model may raise a deterministic miss, never lower it. */
  private async withModelJudgment(
    session: StagedSession, piece: StagedPiece, outcome: GradeOutcome, question: string, answerKey: string
  ): Promise<GradeOutcome> {
    const judged = await this.judge(session, piece, question, answerKey, outcome.answerText);
    const rank = { incorrect: 0, partial: 1, correct: 2 } as const;
    if (rank[judged.grade] <= rank[outcome.grade as keyof typeof rank]) return outcome;
    return { ...outcome, grade: judged.grade, message: `${judged.reason} ${outcome.message}`, modelJudged: true };
  }

  /** One Answer Grader call; budget exhaustion or failure counts as partial (spec §16). */
  private async judge(
    session: StagedSession, piece: StagedPiece, question: string, answerKey: string | undefined, answer: string
  ): Promise<ModelGrade> {
    const budget = session.budget;
    if (budget.usedTokens >= budget.maxTokens || budget.usedCalls >= budget.maxCalls) {
      session.fastForward = true;
      return { grade: "partial", reason: "The task budget is used up, so this answer was not judged. Compare it with the explanation." };
    }
    try {
      const result = await this.grader.run({
        pieceId: piece.id, question, answerKey, whyStack: piece.contract.whyStack, diff: piece.diff, answer,
      }, { workspaceId: session.workspaceId, taskId: session.taskId });
      this.charge(budget, result);
      return result.value!;
    } catch {
      return { grade: "partial", reason: "The answer could not be judged right now. Compare it with the explanation." };
    }
  }

  private recordAnswer(session: StagedSession, piece: StagedPiece, outcome: GradeOutcome): void {
    const conceptIds = piece.question?.conceptIds ?? piece.contract.concepts.map((c) => c.id);
    const base = { sessionId: session.sessionId, pieceId: piece.id, conceptIds };
    const kind: GuidedLearningEvent["kind"] =
      outcome.type === "explain" ? "explained" : outcome.type === "fill-in" ? "modified" : "predicted";
    // A fill-in only counts as modified once it is completed (§11).
    if (kind !== "modified" || outcome.grade === "correct") {
      this.hooks.onLearningEvent?.({ ...base, kind, grade: outcome.grade });
    }
    if (outcome.grade === "incorrect" && outcome.misconception) {
      this.hooks.onLearningEvent?.({ ...base, kind: "misconception-detected", belief: outcome.misconception });
    }
  }

  private keyText(question: Question): string {
    switch (question.type) {
      case "predict-choice":
      case "locate":
        return `The answer was "${question.choices[question.answerIndex]}". ${question.explanation}`;
      case "predict-value":
        return `The ${question.keyVerified ? "answer" : "expected answer (not executed)"} was "${question.answerKey}". ${question.explanation}`;
      case "order":
        return `The order was: ${question.items.map((item, i) => `${i + 1}. ${item}`).join("  ")}. ${question.explanation}`;
      case "explain":
        return question.explanation;
    }
  }

  // ── Applying and verifying ───────────────────────────────────────────────

  /**
   * Where the piece goes in the file as it is now (spec §10): unchanged →
   * the staged result; changed elsewhere → rebased by context; otherwise a
   * conflict. `before` and `after` are LF-normalized.
   */
  private async placePiece(
    session: StagedSession, piece: StagedPiece
  ): Promise<{ ok: true; before: string; after: string } | { ok: false; reason: string }> {
    const file = session.files.get(piece.file);
    if (!file) throw new Error(`No staged content for ${piece.file}`);

    const applied = session.pieces
      .filter((p) => p.file === piece.file && p.state === "applied" && p.generation === session.generation)
      .flatMap((p) => p.hunks);
    const expectedBefore = applyHunks(file.originalContent, applied);
    const current = await this.hooks.readFile(piece.file);
    const currentNormalized = current === undefined ? undefined : normalizeEol(current).text;
    const unchanged = currentNormalized === undefined
      ? !file.existed && expectedBefore === ""
      : currentNormalized === expectedBefore;

    if (unchanged) {
      return { ok: true, before: expectedBefore, after: applyHunks(file.originalContent, [...applied, ...piece.hunks]) };
    }
    if (currentNormalized === undefined) return { ok: false, reason: "The file was deleted." };
    const rebased = rebaseHunks(file.originalContent, applied, piece.hunks, currentNormalized);
    return rebased.ok ? { ok: true, before: currentNormalized, after: rebased.content } : rebased;
  }

  private markStale(session: StagedSession, piece: StagedPiece, reason: string): void {
    session.status = "stale";
    session.message = `${piece.file} changed where "${piece.title}" goes. ${reason} ` +
      (this.hooks.readWorkspace
        ? "Regenerate the remaining pieces from your current code, or abandon the session."
        : "Abandon this session and start a new task to continue from your current code.");
  }

  private async applyCurrent(session: StagedSession, piece: StagedPiece): Promise<void> {
    const file = session.files.get(piece.file)!;
    const placed = await this.placePiece(session, piece);
    if (!placed.ok) {
      this.markStale(session, piece, placed.reason);
      return;
    }
    const { before, after } = placed;

    const result = await this.hooks.applyPiece({
      sessionId: session.sessionId,
      pieceId: piece.id,
      title: piece.title,
      file: piece.file,
      newContent: restoreEol(after, file.eol),
      contract: piece.contract,
      range: changedLineRange(before, after),
    });
    if (!result.applied) {
      session.message = result.summary || `Could not apply "${piece.title}".`;
      return;
    }

    piece.state = "applied";
    piece.changeId = result.changeId;
    session.message = undefined;
    if (piece.checkpoint && this.hooks.verifier) {
      // Spec §6.2 step 5: the workspace should build here; ask before running anything.
      session.verification = { pieceId: piece.id, kind: "checkpoint", command: this.hooks.verifier.command, status: "awaiting-approval" };
      return;
    }
    this.advance(session);
  }

  // ── Build mode (07-guided-build-spec.md) ─────────────────────────────────

  private async actBuild(session: StagedSession, piece: StagedPiece, build: BuildStepState, action: GuidedAction): Promise<void> {
    switch (action.type) {
      case "answer": {
        if (build.phase !== "priming" || !piece.question) return;
        const outcome = await this.grade(session, piece, action.answer);
        if (!outcome) return;
        // The question leads into writing; it never unlocks code. One retry after a hint, then write.
        const retry = outcome.grade !== "correct" && piece.attempts.length === 0;
        const holdKey = retry && KEYED_TYPES.includes(outcome.type);
        piece.attempts.push({
          answer: outcome.answerText,
          grade: outcome.grade,
          message: holdKey ? `${outcome.grade === "partial" ? "Partly right." : "Not quite."} Use the hint and try again.` : outcome.message,
          at: new Date().toISOString(),
          ...(outcome.keyVerified !== undefined ? { keyVerified: outcome.keyVerified } : {}),
        });
        this.recordAnswer(session, piece, outcome);
        if (!retry) build.phase = "writing";
        return;
      }
      case "skip":
        if (build.phase === "priming") {
          if (piece.question) piece.attempts.push({ answer: "", grade: "skipped", message: this.keyText(piece.question), at: new Date().toISOString() });
          build.phase = "writing";
        } else if (build.phase === "writing") {
          // Skipping a step writes nothing; later checks may fail if they depend on it.
          build.outcome = "skipped";
          build.phase = "done";
          this.advance(session);
        }
        return;
      case "reveal":
        if (build.phase === "done") return;
        build.phase = "writing";
        build.help = "H5";
        return;
      case "check":
        if (build.phase === "writing") await this.checkStep(session, piece, build);
        return;
      case "stuck":
        if (build.phase === "done") return;
        build.phase = "writing";
        build.help = nextRung(piece, build);
        return;
      case "insert":
        if (build.phase === "writing" && build.help === "H5") await this.insertStep(session, piece, build);
        return;
      case "mark-built":
        if (build.phase === "writing" && build.lastCheck?.canMarkBuilt) {
          this.completeStep(session, piece, build, "Marked as built by you. CoachELA could not check this step.");
        }
        return;
      case "next":
        if (build.phase !== "done") return;
        if (piece.checkpoint && this.hooks.verifier && !build.verified) {
          session.verification = { pieceId: piece.id, kind: "checkpoint", command: this.hooks.verifier.command, status: "awaiting-approval" };
          return;
        }
        this.advance(session);
        return;
      default:
        return;
    }
  }

  /**
   * Check (07 §7): an unchanged file is refused; the same code as CoachELA's
   * is built; otherwise this step's probes, then earlier steps' probes (a
   * regression is reported as such), must all match. A step without probes
   * is checked with the verify command, or the learner may mark it built.
   */
  private async checkStep(session: StagedSession, piece: StagedPiece, build: BuildStepState): Promise<void> {
    const current = normalizeEol((await this.hooks.readFile(piece.file)) ?? "").text;
    if (build.startContent !== undefined && current === build.startContent) {
      build.lastCheck = { verdict: "not-yet", message: `Nothing in ${piece.file} has changed since this step started. Write your code${build.line !== undefined ? ` near line ${build.line + 1}` : ""}, then check.` };
      return;
    }

    const placed = await this.placePiece(session, piece);
    if (placed.ok && sameCode(current, placed.after)) {
      this.completeStep(session, piece, build);
      return;
    }

    const own = build.probes.filter((p) => p.expected !== undefined);
    if (session.probes?.status === "ready" && own.length > 0 && this.hooks.runProbes) {
      const earlier = session.pieces.slice(0, session.cursor)
        .filter((p) => p.build && p.build.outcome && p.build.outcome !== "skipped" && p.build.probes.some((x) => x.expected !== undefined));
      const files = await this.learnerFiles([piece, ...earlier].map((p) => p.file));
      const mine = await this.runAndCompare(files, piece.file, own);
      if (!mine.ok) {
        build.lastCheck = { verdict: "not-yet", message: `${piece.file} does not run yet: ${mine.reason} What is that error pointing at?` };
        return;
      }
      if (mine.failing) {
        const f = mine.failing;
        build.lastCheck = {
          verdict: "not-yet",
          message: `Your code gives ${f.actual} for \`${f.expression}\`; the goal needs ${f.expected}. Which line decides that result?`,
          failing: f, passed: mine.passed, total: own.length,
        };
        return;
      }
      for (const prior of earlier) {
        const theirs = await this.runAndCompare(files, prior.file, prior.build!.probes.filter((x) => x.expected !== undefined));
        if (theirs.ok && theirs.failing) {
          const f = theirs.failing;
          build.lastCheck = {
            verdict: "not-yet",
            message: `This step's checks pass, but step ${prior.order} ("${prior.title}") broke: \`${f.expression}\` now gives ${f.actual} instead of ${f.expected}. What did your change touch that it relies on?`,
            failing: f, passed: own.length, total: own.length,
          };
          return;
        }
      }
      this.completeStep(session, piece, build, undefined, { passed: own.length, total: own.length });
      return;
    }

    if (this.hooks.verifier) {
      build.lastCheck = undefined;
      session.verification = { pieceId: piece.id, kind: "build", command: this.hooks.verifier.command, status: "awaiting-approval" };
      return;
    }
    build.lastCheck = {
      verdict: "not-yet",
      message: "CoachELA cannot run a check for this step, and your code differs from its version. Re-read the goal; if you are confident it is done, mark it built.",
      canMarkBuilt: true,
    };
  }

  /** Runs one module's probes on the learner's files; the first mismatch, if any. */
  private async runAndCompare(
    files: Map<string, string>, module: string, probes: ReadonlyArray<{ expression: string; expected?: string }>
  ): Promise<{ ok: true; failing?: ProbeResult; passed: number } | { ok: false; reason: string }> {
    let run: ProbeRunResult;
    try {
      run = await this.hooks.runProbes!({ files, module, expressions: probes.map((p) => p.expression) });
    } catch (error) {
      run = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!run.ok) return run;
    const index = probes.findIndex((p, i) => run.ok && run.results[i] !== p.expected);
    if (index < 0) return { ok: true, passed: probes.length };
    return { ok: true, passed: index, failing: { expression: probes[index].expression, expected: probes[index].expected!, actual: run.results[index] } };
  }

  /** The learner's workspace, with the editor's current text (unsaved edits included) for the given files. */
  private async learnerFiles(paths: readonly string[]): Promise<Map<string, string>> {
    const files = this.hooks.readWorkspace ? new Map((await this.hooks.readWorkspace()).files) : new Map<string, string>();
    for (const path of new Set(paths)) {
      const text = await this.hooks.readFile(path);
      if (text !== undefined) files.set(path, text);
    }
    return files;
  }

  private async runBuildVerify(
    session: StagedSession, piece: StagedPiece, build: BuildStepState, verifier: NonNullable<GuidedHooks["verifier"]>
  ): Promise<void> {
    let result: { passed: boolean; output: string };
    try {
      result = await verifier.run();
    } catch (error) {
      result = { passed: false, output: error instanceof Error ? error.message : String(error) };
    }
    session.verification = undefined;
    session.status = "active";
    if (result.passed) {
      build.verified = true;
      this.completeStep(session, piece, build, `Your files pass \`${verifier.command}\`.`);
      return;
    }
    const tail = result.output.trim().slice(-1_500);
    build.lastCheck = {
      verdict: "not-yet",
      message: `\`${verifier.command}\` fails with your code. Read the first failure: what did it expect, and what did it get?${tail ? `\n\n${tail}` : ""}`,
    };
  }

  /**
   * Insert for me (07 §8 H5): writes CoachELA's piece into the learner's file
   * through the usual placement. Only after a full reveal, and always
   * recorded as shown.
   */
  private async insertStep(session: StagedSession, piece: StagedPiece, build: BuildStepState): Promise<void> {
    const placed = await this.placePiece(session, piece);
    if (!placed.ok) {
      build.lastCheck = {
        verdict: "not-yet",
        message: `CoachELA cannot place its version in ${piece.file} as it is now (${placed.reason}) Type it from the code shown, then check.`,
      };
      return;
    }
    const result = await this.hooks.applyPiece({
      sessionId: session.sessionId,
      pieceId: piece.id,
      title: piece.title,
      file: piece.file,
      newContent: restoreEol(placed.after, session.files.get(piece.file)?.eol ?? "\n"),
      contract: piece.contract,
      range: changedLineRange(placed.before, placed.after),
    });
    if (!result.applied) {
      build.lastCheck = { verdict: "not-yet", message: result.summary || `Could not insert "${piece.title}".` };
      return;
    }
    piece.changeId = result.changeId;
    this.completeStep(session, piece, build, "Inserted CoachELA's version.");
  }

  /** Outcome from the help used (07 §8, §10): up to H2 the idea is still the learner's. */
  private completeStep(
    session: StagedSession, piece: StagedPiece, build: BuildStepState, note?: string, probeCount?: { passed: number; total: number }
  ): void {
    const outcome: StepOutcome = build.help === "H5" ? "shown" : build.help === "H3" || build.help === "H4" ? "built-with-help" : "built";
    build.outcome = outcome;
    build.phase = "done";
    piece.state = "applied";
    const concept = build.concept.idea ? ` That's a ${build.concept.name}: ${build.concept.idea}` : "";
    const headline = outcome === "built"
      ? `You built it yourself.${concept}`
      : outcome === "built-with-help"
        ? `You built it, with help from the ${build.help === "H3" ? "skeleton" : "fill-in"}.${concept}`
        : "Done. You saw CoachELA's version first, so this step counts as shown.";
    build.lastCheck = { verdict: "built", message: note ? `${note} ${headline}` : headline, ...(probeCount ?? {}) };
    const conceptIds = piece.contract.concepts.map((c) => c.id);
    if (outcome === "shown") {
      this.hooks.onLearningEvent?.({ kind: "seen", sessionId: session.sessionId, pieceId: piece.id, conceptIds });
    } else {
      this.hooks.onLearningEvent?.({ kind: "modified", sessionId: session.sessionId, pieceId: piece.id, conceptIds, grade: outcome === "built" ? "correct" : "partial" });
    }
  }

  /** Records where a newly opened step starts: the learner's file and, when it can be placed, the line (07 §6). */
  private async openStep(session: StagedSession): Promise<void> {
    const piece = session.status === "active" ? session.pieces[session.cursor] : undefined;
    const build = piece?.build;
    if (!piece || !build || build.phase === "done" || build.startContent !== undefined) return;
    build.startContent = normalizeEol((await this.hooks.readFile(piece.file)) ?? "").text;
    const placed = await this.placePiece(session, piece);
    build.line = placed.ok ? changedLineRange(placed.before, placed.after).startLine : undefined;
  }

  // ── Answer-key checks (spec §7.3) ────────────────────────────────────────

  /**
   * Runs each value question's check against the solution as of its piece.
   * A matching result confirms the key. A different result means the model
   * misread the code, so the question is dropped and the piece revealed
   * directly (as with a leaking question, §16). A check that cannot run
   * leaves the key labelled "not executed".
   */
  private async checkKeys(session: StagedSession): Promise<void> {
    const keyCheck = session.keyCheck;
    const checkKey = this.hooks.checkKey;
    if (session.status !== "ready" || keyCheck?.status !== "available" || !checkKey) return;
    keyCheck.status = "running";
    const workspace = this.hooks.readWorkspace ? (await this.hooks.readWorkspace()).files : new Map<string, string>();
    let confirmed = 0;
    let dropped = 0;
    let unverified = 0;
    for (const piece of session.pieces) {
      const question = piece.question;
      if (question?.type !== "predict-value" || !question.check) continue;
      const files = new Map(workspace);
      for (const [path, content] of this.filesAtPiece(session, piece)) files.set(path, content);
      let result: Awaited<ReturnType<NonNullable<GuidedHooks["checkKey"]>>>;
      try {
        result = await checkKey({ files, module: piece.file, expression: question.check });
      } catch (error) {
        result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
      if (!result.ok) {
        unverified++;
      } else if (answersMatch(result.value, question.answerKey)) {
        question.keyVerified = true;
        confirmed++;
      } else {
        piece.question = undefined;
        piece.level = initialLevel(session.mode, false);
        dropped++;
      }
    }
    session.keyCheck = { status: "done", count: keyCheck.count, confirmed, dropped, unverified };
    session.message = `Answer keys: ${confirmed} confirmed by running them` +
      (dropped ? `, ${dropped} question(s) dropped because the run disagreed with the expected answer` : "") +
      (unverified ? `, ${unverified} could not run and stay labelled "not executed"` : "") + ".";
  }

  /** The solution's files with this piece and every earlier piece of the current generation applied (LF). */
  private filesAtPiece(session: StagedSession, piece: StagedPiece): Map<string, string> {
    const upTo = session.pieces.slice(0, session.pieces.indexOf(piece) + 1)
      .filter((p) => p.generation === session.generation);
    const result = new Map<string, string>();
    for (const [path, file] of session.files) {
      result.set(path, applyHunks(file.originalContent, upTo.filter((p) => p.file === path).flatMap((p) => p.hunks)));
    }
    return result;
  }

  // ── Write it myself (spec §7.1, P1) ──────────────────────────────────────

  /**
   * Grades the learner's version of the piece's file. The same code as the
   * staged result (ignoring whitespace) is correct at once; anything else
   * waits for approval to run the verify command against it.
   */
  private async submitOwn(session: StagedSession, piece: StagedPiece, content: string): Promise<void> {
    const current = await this.hooks.readFile(piece.file);
    const base = normalizeEol(current ?? "").text;
    const mine = normalizeEol(content).text;
    if (sameCode(mine, base)) {
      session.message = `Your version is the same as ${piece.file} now. Write the piece, then check it.`;
      return;
    }
    piece.own = { content: mine, base, passed: false };
    session.message = undefined;

    const placed = await this.placePiece(session, piece);
    if (placed.ok && sameCode(mine, placed.after)) {
      this.ownPassed(session, piece, "Your version matches CoachELA's. You can apply either one.");
      return;
    }
    session.verification = { pieceId: piece.id, kind: "own-code", command: this.hooks.verifier!.command, status: "awaiting-approval" };
  }

  private ownPassed(session: StagedSession, piece: StagedPiece, message: string): void {
    piece.own!.passed = true;
    piece.attempts.push({ answer: "(own version)", grade: "correct", message, at: new Date().toISOString() });
    this.hooks.onLearningEvent?.({
      kind: "modified", sessionId: session.sessionId, pieceId: piece.id,
      conceptIds: piece.contract.concepts.map((c) => c.id), grade: "correct",
    });
    this.setLevel(piece, "L4");
  }

  /** Runs the approved trial of the learner's version; the host restores the file afterwards. */
  private async runTrial(session: StagedSession, piece: StagedPiece): Promise<void> {
    const verification = session.verification!;
    let result: { passed: boolean; output: string };
    try {
      result = await this.hooks.trial!({ file: piece.file, content: restoreEol(piece.own!.content, session.files.get(piece.file)?.eol ?? "\n") });
    } catch (error) {
      result = { passed: false, output: error instanceof Error ? error.message : String(error) };
    }
    session.verification = undefined;
    session.status = "active";
    if (result.passed) {
      this.ownPassed(session, piece,
        `Your version passes \`${verification.command}\`. Passing means nothing broke, not that it does everything; ` +
        "compare it with CoachELA's version below, then apply the one you prefer.");
      return;
    }
    const tail = result.output.trim().slice(-1_500);
    piece.attempts.push({
      answer: "(own version)",
      grade: "incorrect",
      message: `Your version fails \`${verification.command}\`. Fix it in the scratch editor and check again, or ask for help.${tail ? `\n\n${tail}` : ""}`,
      at: new Date().toISOString(),
    });
    piece.own!.passed = false;
    if (piece.question) this.setLevel(piece, this.availableLevel(piece, nextLevel(piece.level, "answer-incorrect", piece.question.type)));
  }

  /**
   * Writes the learner's passed version. Its trial already ran the verify
   * command, so the checkpoint counts as tested. The remaining pieces were
   * written against CoachELA's version, so they are regenerated (spec §10).
   */
  private async applyOwn(session: StagedSession, piece: StagedPiece): Promise<void> {
    const own = piece.own!;
    const current = normalizeEol((await this.hooks.readFile(piece.file)) ?? "").text;
    if (current !== own.base) {
      own.passed = false;
      session.message = `${piece.file} changed after you checked your version. Check it again before applying.`;
      return;
    }
    const eol = session.files.get(piece.file)?.eol ?? "\n";
    const result = await this.hooks.applyPiece({
      sessionId: session.sessionId,
      pieceId: piece.id,
      title: `${piece.title} (your version)`,
      file: piece.file,
      newContent: restoreEol(own.content, eol),
      contract: piece.contract,
      range: changedLineRange(own.base, own.content),
    });
    if (!result.applied) {
      session.message = result.summary || `Could not apply your version of "${piece.title}".`;
      return;
    }
    piece.state = "applied";
    piece.changeId = result.changeId;
    session.message = undefined;
    this.hooks.onLearningEvent?.({
      kind: "tested", sessionId: session.sessionId, pieceId: piece.id, conceptIds: piece.contract.concepts.map((c) => c.id),
    });
    const remaining = session.pieces.length - session.cursor - 1;
    if (remaining > 0 && this.hooks.readWorkspace) {
      await this.regenerate(session, true);
    } else {
      this.advance(session);
    }
  }

  private ownCodeEnabled(): boolean {
    return Boolean(this.hooks.trial && this.hooks.verifier);
  }

  /**
   * Spec §10 conflict case: a new solution against the current workspace,
   * which already contains the applied pieces and the learner's edits.
   * Applied pieces stay done; only the unapplied ones are replaced, each
   * explained and validated again before the learner sees it.
   */
  private async regenerate(session: StagedSession, afterOwnCode = false): Promise<void> {
    if (session.status !== "stale" && !afterOwnCode) return;
    if (!this.hooks.readWorkspace) {
      session.message = "Regenerating is not available here. Abandon this session and start a new task.";
      return;
    }
    const applied = session.pieces.filter((p) => p.state === "applied");
    const request = applied.length === 0
      ? session.goal
      : `${session.goal}\n\nPart of this is already in the files: ${applied.map((p) => p.title).join("; ")}. ` +
        "Keep that code and add only what is still missing.";
    const generation = session.generation + 1;
    // The timer pauses while waiting for the learner (§12); this is a new stretch of model work.
    session.budget.startedAt = Date.now();
    let staged: Awaited<ReturnType<GuidedRevealEngine["stage"]>>;
    try {
      this.hooks.onProgress?.("Regenerating the remaining pieces from your current code…");
      staged = await this.stage({
        request,
        workspace: await this.hooks.readWorkspace(),
        mode: session.mode,
        budget: session.budget,
        ctx: { workspaceId: session.workspaceId, taskId: session.taskId },
        generation,
        orderOffset: applied.length,
      });
    } catch (error) {
      staged = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!staged.ok) {
      // Stale, so Regenerate stays offered after a failure that followed an own-version apply.
      session.status = "stale";
      session.message = `Could not regenerate: ${staged.reason}`;
      return;
    }
    session.files = staged.files;
    session.generation = generation;
    session.pieces = [...applied, ...staged.pieces];
    // Approval to run code covers the whole session (07 §7.2), so new steps get expected results too.
    if (session.probes?.status === "ready" && this.hooks.runProbes) await this.deriveExpected(session, staged.pieces);
    session.cursor = applied.length - 1;
    session.status = "active";
    session.message = `Regenerated ${staged.pieces.length} piece(s) from your current code.`;
    this.advance(session);
  }

  private async verify(session: StagedSession): Promise<void> {
    const verification = session.verification;
    const verifier = this.hooks.verifier;
    if (!verification || !verifier || (verification.status !== "awaiting-approval" && verification.status !== "failed")) return;
    if (verification.kind === "build") {
      const piece = session.pieces.find((p) => p.id === verification.pieceId);
      if (!piece?.build) return;
      verification.status = "running";
      await this.runBuildVerify(session, piece, piece.build, verifier);
      return;
    }
    if (verification.kind === "own-code") {
      const piece = session.pieces.find((p) => p.id === verification.pieceId);
      if (!piece?.own || !this.hooks.trial) return;
      verification.status = "running";
      await this.runTrial(session, piece);
      return;
    }
    verification.status = "running";
    verification.output = undefined;
    let result: { passed: boolean; output: string };
    try {
      result = await verifier.run();
    } catch (error) {
      result = { passed: false, output: error instanceof Error ? error.message : String(error) };
    }
    if (result.passed) {
      // Concepts of every piece applied since the previous checkpoint were exercised by this run.
      const index = session.pieces.findIndex((p) => p.id === verification.pieceId);
      let from = index;
      while (from > 0 && !session.pieces[from - 1].checkpoint) from--;
      for (const p of session.pieces.slice(from, index + 1)) {
        this.hooks.onLearningEvent?.({
          kind: "tested", sessionId: session.sessionId, pieceId: p.id, conceptIds: p.contract.concepts.map((c) => c.id),
        });
      }
      session.verification = undefined;
      session.status = "active";
      session.message = `Checkpoint passed: ${verifier.command}`;
      this.advance(session);
    } else {
      verification.status = "failed";
      verification.output = result.output.slice(-MAX_VERIFY_OUTPUT);
      session.status = "needs-attention";
      session.message = `Checkpoint failed: ${verifier.command}. Fix the problem and run it again, or continue without verifying.`;
    }
  }

  private advance(session: StagedSession): void {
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
    if (piece.build) {
      // Mastery may have risen since preparation: a known concept goes straight to writing (07 §5).
      if (piece.build.phase === "priming" && !this.needsQuestion("build", piece.contract)) piece.build.phase = "writing";
      piece.state = "questioning";
      if (piece.build.phase === "priming" && piece.question) {
        this.hooks.onLearningEvent?.({ kind: "seen", sessionId: session.sessionId, pieceId: piece.id, conceptIds: piece.question.conceptIds });
      }
      return;
    }
    let level = piece.level;
    // Budget gone (§16), or mastery rose during the session (Balanced): reveal directly.
    if (session.fastForward || (session.mode === "balanced" && piece.question && !this.needsQuestion("balanced", piece.contract))) {
      level = "L4";
    }
    this.setLevel(piece, level);
    if (piece.state === "questioning" && piece.question) {
      this.hooks.onLearningEvent?.({
        kind: "seen",
        sessionId: session.sessionId,
        pieceId: piece.id,
        conceptIds: piece.question.conceptIds,
      });
    }
  }

  /** Skips scaffold rungs the piece cannot show: no skeleton → L3, no fill-in → L4. */
  private availableLevel(piece: StagedPiece, level: StagedPiece["level"]): StagedPiece["level"] {
    if (level === "L2" && !piece.skeleton) level = "L3";
    if (level === "L3" && !piece.fillIn) level = "L4";
    return level;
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

/** Offers a key check when the host can run one and some value question has a check (spec §7.3). */
function keyCheckOffer(pieces: readonly StagedPiece[], canCheck: boolean): Pick<StagedSession, "keyCheck"> {
  const count = pieces.filter((p) => p.question?.type === "predict-value" && p.question.check).length;
  return canCheck && count > 0 ? { keyCheck: { status: "available", count } } : {};
}

/** The next help rung the step can show (07 §8): no concept idea, skeleton, or fill-in skips that rung. */
function nextRung(piece: StagedPiece, build: BuildStepState): BuildStepState["help"] {
  const rungs = ["H0", "H1", "H2", "H3", "H4", "H5"] as const;
  const available = (rung: (typeof rungs)[number]) =>
    rung === "H2" ? Boolean(build.concept.idea) : rung === "H3" ? Boolean(piece.skeleton) : rung === "H4" ? Boolean(piece.fillIn) : true;
  for (let i = rungs.indexOf(build.help) + 1; i < rungs.length; i++) {
    if (available(rungs[i])) return rungs[i];
  }
  return "H5";
}

/** Build mode asks to run code only when some step has probes and the host can run them. */
function probeOffer(pieces: readonly StagedPiece[], canRun: boolean): GuidedProbeState {
  const steps = pieces.filter((p) => (p.build?.probes.length ?? 0) > 0).length;
  return canRun && steps > 0 ? { status: "needs-approval", steps } : { status: "unavailable", steps: 0 };
}

/** Gives regenerated pieces ids and order numbers that follow the pieces already applied. */
function renumber(drafts: DraftPiece[], generation: number, orderOffset: number): void {
  const ids = new Map(drafts.map((d) => [d.id, `g${generation}-${d.id}`]));
  for (const draft of drafts) {
    draft.id = ids.get(draft.id)!;
    draft.order += orderOffset;
    draft.dependsOn = draft.dependsOn.map((id) => ids.get(id) ?? id);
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
