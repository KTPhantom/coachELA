import { z } from "zod";

export const EvidenceRefSchema = z.object({
  kind: z.enum(["ast", "test", "runtime", "docs", "graph"]),
  ref: z.string(),
  claim: z.string(),
});
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

export const MutationRequestSchema = z.object({
  type: z.enum(["file_write", "file_delete", "file_create", "command_exec", "package_install"]),
  target: z.string(),
  diff: z.string().optional(),
  content: z.string().optional(),
  reason: z.string(),
});
export type MutationRequest = z.infer<typeof MutationRequestSchema>;

export const AgentResultStatusSchema = z.enum(["success", "needs-input", "blocked", "failed"]);
export type AgentResultStatus = z.infer<typeof AgentResultStatusSchema>;

export const AgentResultTraceSchema = z.object({
  agent: z.string(),
  durationMs: z.number().nonnegative(),
  model: z.string().optional(),
  /** Total model tokens consumed by this agent step, when a model was called. */
  tokensUsed: z.number().nonnegative().optional(),
});
export type AgentResultTrace = z.infer<typeof AgentResultTraceSchema>;

export type AgentResult<T = unknown> = {
  status: AgentResultStatus;
  value?: T;
  evidence: EvidenceRef[];
  uncertainty: string[];
  nextQuestions?: string[];
  mutations: MutationRequest[];
  trace: AgentResultTrace;
};

export interface RunContext {
  workspaceId: string;
  taskId: string;
  budgetRemainingTokens?: number;
  abortSignal?: AbortSignal;
}

export interface Agent<I, O> {
  name: string;
  run(input: I, ctx: RunContext): Promise<O>;
}

/** Canonical agent names, recorded in each AgentResult trace. */
export const AgentName = {
  INTENT: "IntentAgent",
  REPOSITORY_ANALYST: "RepositoryAnalystAgent",
  SOLUTION: "SolutionAgent",
  EXPLAINABILITY: "ExplainabilityAgent",
  REVIEWER: "ReviewerAgent",
  QUESTION: "QuestionAgent",
  GRADER: "AnswerGraderAgent",
  DECOMPOSER: "DecomposerAgent",
  GOAL: "GoalAgent",
  PROBE: "ProbeAgent",
  PRIVACY_GUARD: "PrivacyGuardAgent",
} as const;

/** Per-task resource budget, shared across all agent calls in one session. */
export interface TaskBudget {
  /** Maximum total tokens across all model calls */
  maxTokens: number;
  /** Maximum number of individual LLM calls */
  maxCalls: number;
  /** Wall-clock timeout in ms for the entire task */
  timeoutMs: number;
  /** Running totals, updated by the engine after each model call */
  usedTokens: number;
  usedCalls: number;
  startedAt: number;  // Date.now()
}

/** Returns a fresh budget; the defaults suit unit tests, not real model calls. */
export function createDefaultBudget(overrides?: Partial<Omit<TaskBudget, "usedTokens" | "usedCalls" | "startedAt">>): TaskBudget {
  return {
    maxTokens:  overrides?.maxTokens  ?? 8_000,
    maxCalls:   overrides?.maxCalls   ?? 20,
    timeoutMs:  overrides?.timeoutMs  ?? 60_000,
    usedTokens: 0,
    usedCalls:  0,
    startedAt:  Date.now(),
  };
}

/** Returns true when the budget has been exceeded (tokens, calls, or time). */
export function isBudgetExceeded(budget: TaskBudget): boolean {
  return (
    budget.usedTokens >= budget.maxTokens ||
    budget.usedCalls  >= budget.maxCalls  ||
    (Date.now() - budget.startedAt) >= budget.timeoutMs
  );
}
