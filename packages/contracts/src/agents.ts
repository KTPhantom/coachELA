import { z } from "zod";

export const ToolRiskSchema = z.enum(["read", "sandbox", "write", "external"]);
export type ToolRisk = z.infer<typeof ToolRiskSchema>;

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

export interface ToolContext {
  workspaceId: string;
  taskId: string;
  abortSignal?: AbortSignal;
}

export interface Tool {
  name: string;
  risk: ToolRisk;
  execute(args: unknown, ctx: ToolContext): Promise<unknown>;
}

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

// ── M5 additions ─────────────────────────────────────────────────────────────

/** Canonical names for all agents in the M5 catalog. */
export const AgentName = {
  ORCHESTRATOR:         "Orchestrator",
  INTENT:               "IntentAgent",
  REPOSITORY_ANALYST:   "RepositoryAnalystAgent",
  PLANNER:              "PlannerAgent",
  CODE:                 "CodeAgent",
  EXPLAINABILITY:       "ExplainabilityAgent",
  CONTRACT_VALIDATOR:   "ContractValidatorAgent",
  TEST:                 "TestAgent",
  TUTOR:                "TutorAgent",
  REVIEWER:             "ReviewerAgent",
  GRAPH:                "GraphAgent",
  DEBUG:                "DebugAgent",
  PRIVACY_GUARD:        "PrivacyGuardAgent",
  TELEMETRY:            "TelemetryAgent",
} as const;
export type AgentNameValue = typeof AgentName[keyof typeof AgentName];

/** Per-task resource budget. Shared across all agents in one workflow run. */
export interface TaskBudget {
  /** Maximum total tokens across all model calls */
  maxTokens: number;
  /** Maximum number of individual LLM calls */
  maxCalls: number;
  /** Wall-clock timeout in ms for the entire task */
  timeoutMs: number;
  /** Running totals — updated by the orchestrator */
  usedTokens: number;
  usedCalls: number;
  startedAt: number;  // Date.now()
}

/** Returns a fresh budget with default limits suitable for M5 unit work. */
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

/**
 * A typed human checkpoint request.  The orchestrator raises one before
 * state transitions that mutate the workspace.
 */
export interface HumanCheckpoint {
  id: string;
  taskId: string;
  kind: "plan-approval" | "diff-approval" | "command-approval" | "dependency-install";
  description: string;
  risk: ToolRisk;
  /** Arbitrary payload for the UI (diff text, plan summary, etc.) */
  data?: Record<string, unknown>;
  resolvedAt?: string;
  approved?: boolean;
}

/** Raised by PrivacyGuardAgent when potentially dangerous content is found. */
export interface PromptInjectionAlert {
  detected: true;
  patterns: string[];
  /** The sanitised (injection-stripped) version of the input */
  sanitized: string;
}
