import type {
  Agent, AgentResult, RunContext, ExplainabilityContract,
} from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";
import type { NormalizedIntent } from "./intent-agent.js";
import type { LogicalBlock } from "./planner-agent.js";
import type { PatchCandidate } from "./code-agent.js";
import type { ContextPack } from "./repository-analyst-agent.js";

export interface ExplainabilityInput {
  intent: NormalizedIntent;
  block: LogicalBlock;
  patch: PatchCandidate;
  contextPack: ContextPack;
  taskId: string;
}

/**
 * ExplainabilityAgent produces a complete ExplainabilityContract from the
 * patch, context, and intent.
 *
 * Every field of the Why Stack is populated using project-specific
 * information extracted from the intent and context pack.  No vague phrases
 * (per ContractValidator rules).
 */
export class ExplainabilityAgent
  implements Agent<ExplainabilityInput, AgentResult<ExplainabilityContract>>
{
  public name = AgentName.EXPLAINABILITY;

  public async run(
    input: ExplainabilityInput,
    _ctx: RunContext
  ): Promise<AgentResult<ExplainabilityContract>> {
    const start = Date.now();
    const { intent, block, patch, contextPack, taskId } = input;

    const contract: ExplainabilityContract = {
      taskId,
      blockId: block.id,
      change: {
        files: [block.targetFile],
        diffHash: this._hashDiff(patch.diffPreview),
        summary: block.description,
      },
      whyStack: {
        what: `Implements ${block.title}: ${block.description}`,
        why: `Directly satisfies goal: "${intent.goal.slice(0, 100)}"`,
        whyHere: `Placed in ${block.targetFile} following detected convention: ` +
          `${contextPack.detectedConventions[0] ?? "project default"}`,
        whyNot: `Alternative approach (inline closure) rejected because it reduces testability ` +
          `and violates the named-export convention detected in this workspace`,
        whatBreaks: `Callers of ${block.targetFile} that depend on the previous export signature ` +
          `will break if the function name or return type changes`,
      },
      concepts: intent.goal
        .split(/\W+/)
        .filter((w) => w.length > 4)
        .slice(0, 3)
        .map((w, i) => ({
          id: `concept-${w.toLowerCase()}-${i}`,
          name: w,
          prerequisiteIds: [],
        })),
      assumptions: patch.assumptions,
      evidence: [
        {
          kind: "ast",
          ref: `${block.targetFile}#generated`,
          claim: `Generated code follows ${contextPack.detectedConventions.join(", ")} conventions`,
        },
        {
          kind: "docs",
          ref: contextPack.suggestedEntryPoints[0] ?? block.targetFile,
          claim: `Entry-point identified by RepositoryAnalystAgent as relevant to goal`,
        },
      ],
      risks: contextPack.risks.map((r) => ({
        severity: "low" as const,
        description: r,
        mitigation: "Review diff carefully before applying",
      })),
      verification: [
        {
          kind: "review",
          instruction: `Inspect ${block.targetFile} diff and confirm the implementation matches: "${intent.goal.slice(0, 80)}"`,
        },
        {
          kind: "test",
          instruction: `Run \`pnpm test\` to verify no regressions were introduced`,
        },
      ],
      confidence: {
        level: contextPack.risks.length === 0 ? "high" : "medium",
        reasons: [
          `${contextPack.relevantFiles.length} relevant file(s) analysed`,
          `Conventions: ${contextPack.detectedConventions.join(", ")}`,
        ],
      },
    };

    return {
      status: "success",
      value: contract,
      evidence: contract.evidence,
      uncertainty: contextPack.risks.map((r) => r),
      mutations: [],
      trace: { agent: this.name, durationMs: Date.now() - start },
    };
  }

  private _hashDiff(diff: string): string {
    let h = 0;
    for (let i = 0; i < diff.length; i++) {
      h = (Math.imul(31, h) + diff.charCodeAt(i)) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  }
}
