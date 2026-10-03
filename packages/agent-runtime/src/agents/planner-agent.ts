import type { Agent, AgentResult, RunContext } from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";
import type { NormalizedIntent } from "./intent-agent.js";
import type { ContextPack } from "./repository-analyst-agent.js";

export interface LogicalBlock {
  id: string;
  title: string;
  targetFile: string;
  description: string;
  /** Ordered prerequisites — block IDs that must be applied first */
  dependsOn: string[];
  estimatedComplexity: "trivial" | "small" | "medium" | "large";
}

export interface BlockPlan {
  taskId: string;
  goal: string;
  blocks: LogicalBlock[];
  /** Human-readable rationale for the decomposition */
  rationale: string;
}

/**
 * PlannerAgent decomposes a normalised intent into an ordered set of
 * logical blocks, each targeting a specific file/symbol.
 *
 * Decomposition strategy:
 *   - One block per target file change.
 *   - Simpler changes (type definitions, constants) come before complex ones.
 *   - Tests are the last block when the intent involves testing.
 */
export class PlannerAgent
  implements Agent<{ intent: NormalizedIntent; contextPack: ContextPack; taskId: string }, AgentResult<BlockPlan>>
{
  public name = AgentName.PLANNER;

  public async run(
    input: { intent: NormalizedIntent; contextPack: ContextPack; taskId: string },
    _ctx: RunContext
  ): Promise<AgentResult<BlockPlan>> {
    const start = Date.now();
    const { intent, contextPack, taskId } = input;

    const blocks = this._decompose(intent, contextPack, taskId);

    const plan: BlockPlan = {
      taskId,
      goal: intent.goal,
      blocks,
      rationale: `Decomposed "${intent.goal.slice(0, 60)}" into ${blocks.length} logical block(s). ` +
        `Each block targets one file and can be reviewed independently.`,
    };

    return {
      status: "success",
      value: plan,
      evidence: [
        {
          kind: "docs",
          ref: contextPack.suggestedEntryPoints[0] ?? "workspace",
          claim: `Plan derived from ${contextPack.relevantFiles.length} relevant file(s) using ${contextPack.detectedConventions.join(", ")} conventions`,
        },
      ],
      uncertainty: contextPack.risks.length > 0
        ? contextPack.risks.map((r) => `Risk carried forward: ${r}`)
        : [],
      mutations: [],
      trace: { agent: this.name, durationMs: Date.now() - start },
    };
  }

  private _decompose(
    intent: NormalizedIntent,
    ctx: ContextPack,
    taskId: string
  ): LogicalBlock[] {
    const blocks: LogicalBlock[] = [];

    const targets = ctx.suggestedEntryPoints.length > 0
      ? ctx.suggestedEntryPoints
      : ["src/index.ts"];

    targets.forEach((file, i) => {
      const blockId = `${taskId}-block-${i + 1}`;
      blocks.push({
        id: blockId,
        title: `Block ${i + 1}: ${intent.kind} in ${file}`,
        targetFile: file,
        description: `${intent.goal} — changes scoped to ${file}`,
        dependsOn: i > 0 ? [`${taskId}-block-${i}`] : [],
        estimatedComplexity: intent.kind === "refactor" ? "medium" : "small",
      });
    });

    // Add test block last when testing is part of the intent
    if (intent.kind === "test" || intent.acceptanceCriteria.includes("All tests pass")) {
      const testFile = (ctx.suggestedEntryPoints[0] ?? "src/index.ts")
        .replace(/\.ts$/, ".test.ts")
        .replace(/\.py$/, "_test.py");
      blocks.push({
        id: `${taskId}-block-test`,
        title: `Block ${blocks.length + 1}: Add tests in ${testFile}`,
        targetFile: testFile,
        description: `Write/update tests verifying: ${intent.acceptanceCriteria.join("; ")}`,
        dependsOn: blocks.map((b) => b.id),
        estimatedComplexity: "small",
      });
    }

    return blocks;
  }
}
