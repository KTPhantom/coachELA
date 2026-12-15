import type { Agent, AgentResult, RunContext, ExplainabilityContract } from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";

export interface ReviewFinding {
  id: string;
  severity: "info" | "warning" | "critical";
  category: "security" | "correctness" | "maintainability" | "performance" | "style";
  description: string;
  /** Suggested remedy */
  suggestion: string;
  /** Line or range in the patch where the issue was found */
  location?: string;
}

export interface ReviewInput {
  file: string;
  /** Unified diff of the change; only added lines are checked. */
  diff: string;
  contract: ExplainabilityContract;
}

export interface ReviewResult {
  approved: boolean;
  findings: ReviewFinding[];
  alternatives: string[];
  overallAssessment: string;
}

/**
 * ReviewerAgent challenges trade-offs and surfaces risks in the proposed
 * change and its ExplainabilityContract.
 *
 * Checks performed:
 *   - No `any` type in added lines
 *   - No TODO/FIXME/HACK markers in added lines
 *   - High-severity risks in the contract are flagged
 *   - Evidence has at least one AST or test item
 *   - Every Why Stack field is substantive
 */
export class ReviewerAgent implements Agent<ReviewInput, AgentResult<ReviewResult>> {
  public name = AgentName.REVIEWER;

  public async run(
    input: ReviewInput,
    _ctx: RunContext
  ): Promise<AgentResult<ReviewResult>> {
    const start = Date.now();
    const { file, diff, contract } = input;
    const findings: ReviewFinding[] = [];
    const added = diff
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .join("\n");

    // 1. Code quality checks on added lines
    if (/:\s*any\b|\bas any\b|<any>/.test(added)) {
      findings.push({
        id: "rv-any",
        severity: "warning",
        category: "maintainability",
        description: "Generated code uses `any` type which bypasses TypeScript checks",
        suggestion: "Replace with specific type or `unknown`",
      });
    }

    if (/\b(TODO|FIXME|HACK)\b/.test(added)) {
      findings.push({
        id: "rv-todo",
        severity: "warning",
        category: "maintainability",
        description: "Generated code contains unresolved TODO/FIXME markers",
        suggestion: "Resolve or remove all placeholder comments before applying",
      });
    }

    // 2. Contract risk checks
    for (const risk of contract.risks) {
      if (risk.severity === "high") {
        findings.push({
          id: `rv-risk-${findings.length}`,
          severity: "critical",
          category: "correctness",
          description: `High-severity risk in contract: ${risk.description}`,
          suggestion: risk.mitigation ?? "Address this risk before applying the patch",
        });
      }
    }

    // 3. Evidence quality
    const hasAstOrTest = contract.evidence.some(
      (e) => e.kind === "ast" || e.kind === "test"
    );
    if (!hasAstOrTest) {
      findings.push({
        id: "rv-evidence",
        severity: "warning",
        category: "correctness",
        description: "Contract has no AST or test evidence — claims are unsupported",
        suggestion: "Add at least one ast or test evidence item before accepting",
      });
    }

    // 4. Why Stack completeness
    const wsFields = ["what", "why", "whyHere", "whyNot", "whatBreaks"] as const;
    for (const f of wsFields) {
      if (contract.whyStack[f].trim().length < 10) {
        findings.push({
          id: `rv-ws-${f}`,
          severity: "critical",
          category: "maintainability",
          description: `whyStack.${f} is too brief — insufficient explanation`,
          suggestion: `Expand whyStack.${f} with project-specific reasoning`,
        });
      }
    }

    const criticals = findings.filter((f) => f.severity === "critical");
    const approved = criticals.length === 0;

    const result: ReviewResult = {
      approved,
      findings,
      alternatives: approved ? [] : [
        "Expand the Why Stack fields with more specific reasoning",
        "Add test evidence to support the contract claims",
      ],
      overallAssessment: approved
        ? `Patch reviewed with ${findings.length} finding(s) — approved for application`
        : `Patch blocked: ${criticals.length} critical finding(s) must be resolved`,
    };

    return {
      status: approved ? "success" : "needs-input",
      value: result,
      evidence: [
        {
          kind: "docs",
          ref: file,
          claim: `Reviewed change to ${file}: ${result.overallAssessment}`,
        },
      ],
      uncertainty: findings.filter((f) => f.severity === "warning").map((f) => f.description),
      nextQuestions: approved
        ? undefined
        : [`Please address: ${criticals.map((c) => c.description).join("; ")}`],
      mutations: [],
      trace: { agent: this.name, durationMs: Date.now() - start },
    };
  }
}
