import type {
  AgentResult,
  ExplainabilityContract,
  HumanCheckpoint,
  TaskBudget,
} from "@codedrona/contracts";
import { createDefaultBudget, isBudgetExceeded, AgentName } from "@codedrona/contracts";
import { ContractValidator } from "@codedrona/explainability";
import { MockLLMProvider, type LLMProviderGateway } from "./provider.js";
import { PolicyManager } from "./policy.js";
import { IntentAgent, type NormalizedIntent } from "./agents/intent-agent.js";
import { RepositoryAnalystAgent, type WorkspaceContext, type ContextPack } from "./agents/repository-analyst-agent.js";
import { PlannerAgent, type BlockPlan, type LogicalBlock } from "./agents/planner-agent.js";
import { CodeAgent, type PatchCandidate } from "./agents/code-agent.js";
import { ExplainabilityAgent } from "./agents/explainability-agent.js";
import { ReviewerAgent, type ReviewResult } from "./agents/reviewer-agent.js";
import { TutorAgent, type TutorOutput } from "./agents/tutor-agent.js";
import { PrivacyGuardAgent } from "./agents/privacy-guard.js";
import { PromptInjectionDefense } from "./prompt-injection-defense.js";
import type { LearningState } from "@codedrona/contracts";

// ── State machine types ────────────────────────────────────────────────────

export type OrchestratorState =
  | "Intake"
  | "Analyze"
  | "Plan"
  | "AwaitApproval"
  | "Generate"
  | "Explain"
  | "Validate"
  | "AwaitDiffApproval"
  | "Apply"
  | "Verify"
  | "Teach"
  | "Complete"
  | "NeedsAttention";

export interface TaskLifecycleEvent {
  taskId: string;
  previousState: OrchestratorState;
  newState: OrchestratorState;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

/** Full result returned after a complete orchestrator run. */
export interface OrchestratorResult {
  taskId: string;
  finalState: OrchestratorState;
  intent?: NormalizedIntent;
  contextPack?: ContextPack;
  plan?: BlockPlan;
  patch?: PatchCandidate;
  contract?: ExplainabilityContract;
  review?: ReviewResult;
  tutorOutput?: TutorOutput;
  application?: PatchApplicationResult;
  verification?: PatchVerificationResult;
  checkpoints: HumanCheckpoint[];
  budget: TaskBudget;
  retryCount: number;
  history: TaskLifecycleEvent[];
  traces: AgentResult<unknown>[];
}

const MAX_RETRIES = 2;

export interface PatchApplicationResult {
  applied: boolean;
  changeId?: string;
  summary: string;
}

export interface PatchVerificationResult {
  passed: boolean;
  summary: string;
  evidence?: AgentResult<unknown>["evidence"];
}

/** Adapters for the VS Code host to apply approved changes and run verification. */
export interface OrchestratorHooks {
  applyPatch?: (patch: PatchCandidate, contract: ExplainabilityContract) => Promise<PatchApplicationResult>;
  verifyPatch?: (patch: PatchCandidate, contract: ExplainabilityContract) => Promise<PatchVerificationResult>;
}

/** Missing approval handlers deny by default. */
export type CheckpointHandler = (cp: HumanCheckpoint) => Promise<boolean>;

const ALLOWED_TRANSITIONS: Record<OrchestratorState, readonly OrchestratorState[]> = {
  Intake: ["Analyze", "NeedsAttention"],
  Analyze: ["Plan", "NeedsAttention"],
  Plan: ["AwaitApproval", "NeedsAttention"],
  AwaitApproval: ["Generate", "NeedsAttention"],
  Generate: ["Explain", "NeedsAttention"],
  Explain: ["Validate", "NeedsAttention"],
  Validate: ["Explain", "AwaitDiffApproval", "NeedsAttention"],
  AwaitDiffApproval: ["Apply", "NeedsAttention"],
  Apply: ["Verify", "NeedsAttention"],
  Verify: ["Teach", "NeedsAttention"],
  Teach: ["Complete", "NeedsAttention"],
  Complete: [],
  NeedsAttention: [],
};

// ── TaskStateMachine ───────────────────────────────────────────────────────

export class TaskStateMachine {
  private currentState: OrchestratorState = "Intake";
  private history: TaskLifecycleEvent[] = [];

  constructor(public readonly taskId: string) {}

  public getState(): OrchestratorState { return this.currentState; }
  public getHistory(): readonly TaskLifecycleEvent[] { return this.history; }

  public transition(next: OrchestratorState, metadata?: Record<string, unknown>): void {
    const prev = this.currentState;
    if (!ALLOWED_TRANSITIONS[prev].includes(next)) {
      throw new Error(`Invalid task transition: ${prev} -> ${next}`);
    }
    this.currentState = next;
    this.history.push({
      taskId: this.taskId,
      previousState: prev,
      newState: next,
      timestamp: new Date().toISOString(),
      metadata,
    });
  }
}

// ── OrchestratorEngine ─────────────────────────────────────────────────────

/**
 * OrchestratorEngine sequences the full build-and-teach pipeline:
 *
 *   Intake → Analyze → Plan → [checkpoint] → Generate → Explain
 *     → Validate (retry ≤2) → [diff checkpoint] → Apply → Teach → Complete
 *
 * Budget is tracked across all model calls.  Human checkpoints gate
 * mutating transitions.  PrivacyGuard runs before every model call.
 * PromptInjectionDefense scans all file content.
 */
export class OrchestratorEngine {
  private readonly _intent:       IntentAgent;
  private readonly _analyst:      RepositoryAnalystAgent;
  private readonly _planner:      PlannerAgent;
  private readonly _code:         CodeAgent;
  private readonly _explainer:    ExplainabilityAgent;
  private readonly _reviewer:     ReviewerAgent;
  private readonly _tutor:        TutorAgent;
  private readonly _privacyGuard: PrivacyGuardAgent;
  private readonly _injectionDef: PromptInjectionDefense;
  private readonly _validator:    ContractValidator;

  constructor(
    private readonly _policy: PolicyManager = new PolicyManager(),
    private readonly _checkpointHandler: CheckpointHandler = async () => false,
    private readonly _hooks: OrchestratorHooks = {},
    provider: LLMProviderGateway = new MockLLMProvider("Generated implementation stub")
  ) {
    this._intent       = new IntentAgent(provider);
    this._analyst      = new RepositoryAnalystAgent();
    this._planner      = new PlannerAgent();
    this._code         = new CodeAgent(provider);
    this._explainer    = new ExplainabilityAgent(provider);
    this._reviewer     = new ReviewerAgent();
    this._tutor        = new TutorAgent();
    this._privacyGuard = new PrivacyGuardAgent();
    this._injectionDef = new PromptInjectionDefense();
    this._validator    = new ContractValidator();
  }

  public async run(params: {
    rawPrompt: string;
    workspaceContext: WorkspaceContext;
    learningState?: LearningState;
    budget?: Partial<Omit<TaskBudget, "usedTokens" | "usedCalls" | "startedAt">>;
  }): Promise<OrchestratorResult> {
    const taskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const fsm = new TaskStateMachine(taskId);
    const budget = createDefaultBudget(params.budget);
    const traces: AgentResult<unknown>[] = [];
    const checkpoints: HumanCheckpoint[] = [];
    const ctx = { workspaceId: params.workspaceContext.workspaceId, taskId };

    const result: OrchestratorResult = {
      taskId,
      finalState: "Intake",
      checkpoints,
      budget,
      retryCount: 0,
      history: fsm.getHistory() as TaskLifecycleEvent[],
      traces,
    };

    try {
      // ── Intake: scan all file content for prompt injection ────────────────
      const allContent = Array.from(params.workspaceContext.files.values());
      const injectionScan = this._injectionDef.scanAll(allContent);
      if (!injectionScan.isClean) {
        // Replace injected content in the workspace context
        const sanitizedFiles = new Map<string, string>();
        for (const [uri] of params.workspaceContext.files.entries()) {
          const raw = params.workspaceContext.files.get(uri) ?? "";
          sanitizedFiles.set(uri, this._injectionDef.scan(raw).sanitized);
        }
        params.workspaceContext = { ...params.workspaceContext, files: sanitizedFiles };
      }

      // ── Analyze ───────────────────────────────────────────────────────────
      fsm.transition("Analyze");
      this._checkBudget(budget);

      const intentResult = await this._intent.run(
        { rawPrompt: params.rawPrompt, activeFileUri: ctx.workspaceId },
        ctx
      );
      this._chargeCall(budget, intentResult);
      traces.push(intentResult as AgentResult<unknown>);
      if (intentResult.status !== "success" && intentResult.status !== "needs-input") {
        fsm.transition("NeedsAttention", { reason: "IntentAgent failed" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }
      result.intent = intentResult.value!;

      const analystResult = await this._analyst.run(
        { intent: result.intent, context: params.workspaceContext },
        ctx
      );
      this._chargeCall(budget, analystResult);
      traces.push(analystResult as AgentResult<unknown>);
      result.contextPack = analystResult.value!;

      // ── Plan ──────────────────────────────────────────────────────────────
      fsm.transition("Plan");
      this._checkBudget(budget);

      const planResult = await this._planner.run(
        { intent: result.intent, contextPack: result.contextPack, taskId },
        ctx
      );
      this._chargeCall(budget, planResult);
      traces.push(planResult as AgentResult<unknown>);
      result.plan = planResult.value!;

      // ── Human checkpoint: plan approval ───────────────────────────────────
      fsm.transition("AwaitApproval");
      const planCp: HumanCheckpoint = {
        id: `cp-plan-${taskId}`,
        taskId,
        kind: "plan-approval",
        description: `Approve plan with ${result.plan.blocks.length} block(s): ${result.plan.rationale.slice(0, 100)}`,
        risk: "write",
        data: {
          blockCount: result.plan.blocks.length,
          blocks: result.plan.blocks.map((block) => ({
            title: block.title,
            targetFile: block.targetFile,
            description: block.description,
          })),
        },
      };
      checkpoints.push(planCp);
      const planApproved = await this._checkpointHandler(planCp);
      planCp.resolvedAt = new Date().toISOString();
      planCp.approved = planApproved;
      if (!planApproved) {
        fsm.transition("NeedsAttention", { reason: "Plan rejected by user" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }

      // ── Generate + Explain + Validate (with retry) ────────────────────────
      const firstBlock: LogicalBlock = result.plan.blocks[0];

      fsm.transition("Generate");
      this._checkBudget(budget);

      // Run PrivacyGuard on the context before model call
      const contextStr = [...params.workspaceContext.files.values()].join("\n").slice(0, 2_000);
      const guardResult = await this._privacyGuard.run({ context: contextStr, callerAgent: AgentName.CODE }, ctx);
      traces.push(guardResult as AgentResult<unknown>);
      if (guardResult.value?.blocked) {
        fsm.transition("NeedsAttention", { reason: "PrivacyGuard blocked outbound context" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }

      const codeResult = await this._code.run(
        {
          block: firstBlock,
          userRequest: params.rawPrompt,
          existingContent: this._safeCodeContext(
            firstBlock.description,
            params.workspaceContext.files.get(firstBlock.targetFile) ?? ""
          ),
          conventions: result.contextPack.detectedConventions,
        },
        ctx
      );
      this._chargeCall(budget, codeResult);
      traces.push(codeResult as AgentResult<unknown>);
      result.patch = codeResult.value!;

      // Explain → Validate retry loop
      let contract: ExplainabilityContract | undefined;
      let retryCount = 0;
      let validationErrors: string[] = [];

      while (retryCount <= MAX_RETRIES) {
        fsm.transition("Explain", { attempt: retryCount });
        this._checkBudget(budget);

        const explainResult = await this._explainer.run(
          {
            intent: result.intent,
            block: firstBlock,
            patch: result.patch,
            contextPack: result.contextPack,
            taskId,
            previousErrors: validationErrors,
          },
          ctx
        );
        this._chargeCall(budget, explainResult);
        traces.push(explainResult as AgentResult<unknown>);
        contract = explainResult.value!;

        fsm.transition("Validate");
        const validation = this._validator.validate(contract);
        if (validation.isValid) {
          break;
        }

        validationErrors = validation.errors;
        retryCount++;
        result.retryCount = retryCount;

        if (retryCount > MAX_RETRIES) {
          fsm.transition("NeedsAttention", { reason: "Contract validation failed after max retries", errors: validationErrors });
          return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
        }
      }

      result.contract = contract!;

      // ── Reviewer ─────────────────────────────────────────────────────────
      const reviewResult = await this._reviewer.run(
        { patch: result.patch, contract: result.contract },
        ctx
      );
      traces.push(reviewResult as AgentResult<unknown>);
      result.review = reviewResult.value!;

      if (!result.review.approved) {
        fsm.transition("NeedsAttention", { reason: "Reviewer rejected the proposed patch" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }

      // ── Human checkpoint: diff approval ───────────────────────────────────
      fsm.transition("AwaitDiffApproval");
      const diffCp: HumanCheckpoint = {
        id: `cp-diff-${taskId}`,
        taskId,
        kind: "diff-approval",
        description: `Approve diff for ${result.patch.targetFile}: ${result.contract.change.summary.slice(0, 80)}`,
        risk: "write",
        data: { diff: result.patch.diffPreview, approved: result.review.approved },
      };
      checkpoints.push(diffCp);
      const diffApproved = await this._checkpointHandler(diffCp);
      diffCp.resolvedAt = new Date().toISOString();
      diffCp.approved = diffApproved;
      if (!diffApproved) {
        fsm.transition("NeedsAttention", { reason: "Diff rejected by user" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }

      // ── Apply → Teach → Complete ──────────────────────────────────────────
      if (!this._hooks.applyPatch) {
        fsm.transition("NeedsAttention", { reason: "No approved-patch application handler is configured" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }
      fsm.transition("Apply");
      result.application = await this._hooks.applyPatch(result.patch, result.contract);
      if (!result.application.applied) {
        fsm.transition("NeedsAttention", { reason: result.application.summary || "Patch application failed" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }

      if (!this._hooks.verifyPatch) {
        fsm.transition("NeedsAttention", { reason: "No patch verification handler is configured" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }
      fsm.transition("Verify");
      result.verification = await this._hooks.verifyPatch(result.patch, result.contract);
      if (!result.verification.passed) {
        fsm.transition("NeedsAttention", { reason: result.verification.summary || "Patch verification failed" });
        return { ...result, finalState: "NeedsAttention", history: [...fsm.getHistory()] };
      }
      fsm.transition("Teach");

      const tutorResult = await this._tutor.run(
        {
          contract: result.contract,
          learningState: params.learningState,
          userId: "default-user",
          workspaceId: params.workspaceContext.workspaceId,
        },
        ctx
      );
      traces.push(tutorResult as AgentResult<unknown>);
      result.tutorOutput = tutorResult.value!;

      fsm.transition("Complete");

    } catch (err) {
      fsm.transition("NeedsAttention", {
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    return {
      ...result,
      finalState: fsm.getState(),
      history: [...fsm.getHistory()],
      budget,
      traces,
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private _checkBudget(budget: TaskBudget): void {
    if (isBudgetExceeded(budget)) {
      throw new Error(`Task budget exceeded: ${budget.usedTokens} tokens, ${budget.usedCalls} calls`);
    }
  }

  private _chargeCall(budget: TaskBudget, result: AgentResult<unknown>): void {
    budget.usedCalls += 1;
    budget.usedTokens += result.trace.tokensUsed ?? 0;
  }

  private _safeCodeContext(description: string, existingContent: string): string {
    const scan = this._privacyGuard.scan(`${description}\n${existingContent}`);
    if (scan.blocked || scan.redactionsCount > 0) {
      throw new Error(
        `PrivacyGuard blocked CodeAgent input because it contains sensitive material (${scan.redactedCategories.join(", ")}). Remove or relocate it before retrying.`
      );
    }
    return existingContent;
  }
}
