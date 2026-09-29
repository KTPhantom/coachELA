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
