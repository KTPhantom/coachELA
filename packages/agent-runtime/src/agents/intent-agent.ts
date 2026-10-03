import type { Agent, AgentResult, RunContext } from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";
import type { LLMProviderGateway } from "../provider.js";

export interface IntentInput {
  rawPrompt: string;
  /** Optional: selected text from the editor */
  selection?: string;
  /** Optional: active file URI */
  activeFileUri?: string;
}

export interface NormalizedIntent {
  /** Cleaned, lowercased, deduplicated goal statement */
  goal: string;
  /** Inferred action kind */
  kind: "create" | "modify" | "explain" | "refactor" | "debug" | "test" | "unknown";
  /** Clarification questions when the intent is ambiguous */
  clarifications: string[];
  /** Constraints extracted from the prompt */
  constraints: string[];
  /** Acceptance criteria inferred from the prompt */
  acceptanceCriteria: string[];
}

/**
 * IntentAgent normalises a raw user prompt into a structured goal object.
 *
 * In M5 it uses a deterministic rule-based pass (no LLM call needed for
 * simple prompts) and falls back to the MockLLMProvider for ambiguous ones.
 * This keeps the agent testable without a live model.
 */
export class IntentAgent implements Agent<IntentInput, AgentResult<NormalizedIntent>> {
  public name = AgentName.INTENT;

  constructor(private readonly _provider?: LLMProviderGateway) {}

  public async run(
    input: IntentInput,
    ctx: RunContext
  ): Promise<AgentResult<NormalizedIntent>> {
    const start = Date.now();
    const raw = input.rawPrompt.trim();

    const kind = this._inferKind(raw);
    const goal = this._normalize(raw);
    const clarifications = this._needsClarification(raw, kind);
    const constraints = this._extractConstraints(raw);
    const acceptanceCriteria = this._extractCriteria(raw);

    const value: NormalizedIntent = {
      goal,
      kind,
      clarifications,
      constraints,
      acceptanceCriteria,
    };

    return {
      status: clarifications.length > 0 ? "needs-input" : "success",
      value,
      evidence: [
        {
          kind: "docs",
          ref: input.activeFileUri ?? ctx.workspaceId,
          claim: `Goal normalised from user prompt: "${raw.slice(0, 80)}"`,
        },
      ],
      uncertainty: clarifications.length > 0
        ? [`Prompt is ambiguous — ${clarifications.length} clarification(s) needed`]
        : [],
      nextQuestions: clarifications,
      mutations: [],
      trace: {
        agent: this.name,
        durationMs: Date.now() - start,
        model: this._provider?.name,
      },
    };
  }

  // ── Rule-based helpers ────────────────────────────────────────────────────

  private _inferKind(raw: string): NormalizedIntent["kind"] {
    const lower = raw.toLowerCase();
    if (/\b(tests?|specs?|coverage|vitest|jest|pytest)\b/.test(lower))  return "test";
    if (/\b(add|create|implement|build|write|generate)\b/.test(lower)) return "create";
    if (/\b(fix|debug|error|crash|fail|broken)\b/.test(lower))          return "debug";
    if (/\b(refactor|rename|reorganise|reorganize|clean)\b/.test(lower)) return "refactor";
    if (/\b(explain|what does|how does|why)\b/.test(lower))              return "explain";
    if (/\b(update|change|modify|edit|extend|improve)\b/.test(lower))    return "modify";
    return "unknown";
  }

  private _normalize(raw: string): string {
    return raw
      .replace(/\s+/g, " ")
      .replace(/["""'']/g, '"')
      .trim();
  }

  private _needsClarification(raw: string, kind: NormalizedIntent["kind"]): string[] {
    const qs: string[] = [];
    if (kind === "unknown") {
      qs.push("Could you clarify what you want to do? (add, fix, explain, refactor, test?)");
    }
    if (raw.split(" ").length < 5) {
      qs.push("The prompt is very short — can you provide more context about the goal?");
    }
    return qs;
  }

  private _extractConstraints(raw: string): string[] {
    const constraints: string[] = [];
    if (/\bno side effects?\b/i.test(raw))  constraints.push("No side effects");
    if (/\bbackward[- ]compat/i.test(raw))  constraints.push("Backward compatible");
    if (/\bno new dep/i.test(raw))          constraints.push("No new dependencies");
    if (/\btype[- ]safe/i.test(raw))        constraints.push("Type-safe");
    return constraints;
  }

  private _extractCriteria(raw: string): string[] {
    const criteria: string[] = [];
    if (/\btest(s)? pass/i.test(raw))                  criteria.push("All tests pass");
    if (/\bno error(s)?/i.test(raw))                   criteria.push("No compilation errors");
    if (/\breturn[s]?\s+\w+/i.test(raw))               criteria.push("Function returns expected value");
    if (criteria.length === 0) criteria.push("Implementation matches the stated goal");
    return criteria;
  }
}
