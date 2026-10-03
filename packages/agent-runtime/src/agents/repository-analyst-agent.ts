import type { Agent, AgentResult, RunContext } from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";
import type { NormalizedIntent } from "./intent-agent.js";

export interface WorkspaceContext {
  workspaceId: string;
  /** Map of relative path → file content (subset relevant to the task) */
  files: Map<string, string>;
  /** Existing graph node IDs related to the task */
  graphNodeIds?: string[];
}

export interface ContextPack {
  relevantFiles: string[];
  detectedConventions: string[];
  risks: string[];
  constraints: string[];
  suggestedEntryPoints: string[];
}

/**
 * RepositoryAnalystAgent inspects the workspace context, extracts relevant
 * files/symbols, detects coding conventions, and surfaces risks before
 * planning begins.
 */
export class RepositoryAnalystAgent
  implements Agent<{ intent: NormalizedIntent; context: WorkspaceContext }, AgentResult<ContextPack>>
{
  public name = AgentName.REPOSITORY_ANALYST;

  public async run(
    input: { intent: NormalizedIntent; context: WorkspaceContext },
    ctx: RunContext
  ): Promise<AgentResult<ContextPack>> {
    const start = Date.now();
    const { intent, context } = input;

    const relevantFiles = this._findRelevantFiles(intent.goal, context.files);
    const detectedConventions = this._detectConventions(context.files);
    const risks = this._surfaceRisks(intent, context.files);
    const constraints = [...intent.constraints];
    const suggestedEntryPoints = relevantFiles.slice(0, 3);

    const pack: ContextPack = {
      relevantFiles,
      detectedConventions,
      risks,
      constraints,
      suggestedEntryPoints,
    };

    return {
      status: "success",
      value: pack,
      evidence: relevantFiles.map((f) => ({
        kind: "ast" as const,
        ref: f,
        claim: `File identified as relevant to goal: "${intent.goal.slice(0, 60)}"`,
      })),
      uncertainty: risks.map((r) => `Risk: ${r}`),
      mutations: [],
      trace: { agent: this.name, durationMs: Date.now() - start },
    };
  }

  private _findRelevantFiles(goal: string, files: Map<string, string>): string[] {
    const keywords = goal.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    const scored: Array<{ path: string; score: number }> = [];

    for (const [path, content] of files.entries()) {
      const haystack = (path + " " + content).toLowerCase();
      const score = keywords.filter((kw) => haystack.includes(kw)).length;
      if (score > 0) scored.push({ path, score });
    }

    return scored
      .sort((a, b) => b.score - a.score)
      .map((s) => s.path);
  }

  private _detectConventions(files: Map<string, string>): string[] {
    const conventions: string[] = [];
    const allContent = Array.from(files.values()).join("\n");

    if (/^import .+ from ['"]/.test(allContent))        conventions.push("ESM imports");
    if (/const .+ = require\(/.test(allContent))        conventions.push("CommonJS require");
    if (/export (default|class|function)/.test(allContent)) conventions.push("Named exports");
    if (/async function|async \(/.test(allContent))     conventions.push("Async/await");
    if (/interface \w+/.test(allContent))               conventions.push("TypeScript interfaces");
    if (/z\.object\(/.test(allContent))                 conventions.push("Zod schemas");
    if (conventions.length === 0)                       conventions.push("No clear convention detected");

    return conventions;
  }

  private _surfaceRisks(intent: NormalizedIntent, files: Map<string, string>): string[] {
    const risks: string[] = [];

    if (intent.kind === "modify" && files.size === 0) {
      risks.push("No existing files provided — modification target is unclear");
    }
    if (files.size > 50) {
      risks.push("Large workspace context — analysis may be incomplete");
    }
    if (intent.kind === "debug") {
      risks.push("Debug task — changes may introduce regressions if test coverage is low");
    }

    return risks;
  }
}
