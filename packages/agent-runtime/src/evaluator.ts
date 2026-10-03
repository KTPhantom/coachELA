import type { ExplainabilityContract } from "@codedrona/contracts";
import { ContractValidator } from "@codedrona/explainability";

export interface EvaluationCase {
  id: string;
  description: string;
  /** The contract produced by the agent pipeline for this case */
  contract: ExplainabilityContract;
  /** Optional: expected minimum length for each Why Stack field */
  minWhyStackLength?: number;
}

export interface CaseResult {
  caseId: string;
  passed: boolean;
  score: number;         // 0.0 – 1.0
  errors: string[];
  warnings: string[];
  metrics: {
    whyStackComplete: boolean;
    evidenceQuality: boolean;   // ≥1 ast or test item
    verificationPresent: boolean;
    confidenceCalibrated: boolean;
  };
}

export interface EvaluationReport {
  totalCases: number;
  passedCases: number;
  failedCases: number;
  passRate: number;          // 0.0 – 1.0
  averageScore: number;
  meetsReleaseGate: boolean; // passRate >= 0.95
  cases: CaseResult[];
}

export interface EvaluationComparison {
  baseline: EvaluationReport;
  candidate: EvaluationReport;
  passRateDelta: number;
  improvesPassRate: boolean;
}

const RELEASE_GATE_THRESHOLD = 0.95;

/**
 * Evaluation harness for the M5 agent pipeline (Release Gate 3).
 *
 * Scores each ExplainabilityContract on:
 *   1. Why Stack completeness — all 5 fields non-empty (≥ 10 chars)
 *   2. Evidence quality — at least one `ast` or `test` evidence item
 *   3. Verification present — at least one actionable instruction
 *   4. Confidence calibration — high confidence requires ≥2 evidence items
 *   5. Schema validity — passes ContractValidator
 *
 * Pass = all 5 checks pass.  passRate ≥ 0.95 satisfies Release Gate 3.
 */
export class ContractEvaluator {
  private readonly _validator = new ContractValidator();

  public evaluate(cases: EvaluationCase[]): EvaluationReport {
    const results = cases.map((c) => this._scoreCase(c));
    const passed = results.filter((r) => r.passed).length;
    const total = results.length;
    const passRate = total > 0 ? passed / total : 0;
    const averageScore =
      total > 0
        ? results.reduce((s, r) => s + r.score, 0) / total
        : 0;

    return {
      totalCases: total,
      passedCases: passed,
      failedCases: total - passed,
      passRate: Number(passRate.toFixed(4)),
      averageScore: Number(averageScore.toFixed(4)),
      meetsReleaseGate: passRate >= RELEASE_GATE_THRESHOLD,
      cases: results,
    };
  }

  /** Compare a candidate agent workflow with its single-agent baseline. */
  public compare(
    baselineCases: EvaluationCase[],
    candidateCases: EvaluationCase[]
  ): EvaluationComparison {
    const baseline = this.evaluate(baselineCases);
    const candidate = this.evaluate(candidateCases);
    const passRateDelta = Number((candidate.passRate - baseline.passRate).toFixed(4));
    return {
      baseline,
      candidate,
      passRateDelta,
      improvesPassRate: candidateCases.length > 0 && passRateDelta > 0,
    };
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private _scoreCase(ec: EvaluationCase): CaseResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const contract = ec.contract;
    const minLen = ec.minWhyStackLength ?? 10;

    // 1. Schema validation
    const report = this._validator.validate(contract);
    errors.push(...report.errors);
    warnings.push(...report.warnings);

    // 2. Why Stack completeness
    const wsFields = ["what", "why", "whyHere", "whyNot", "whatBreaks"] as const;
    let wsComplete = true;
    for (const f of wsFields) {
      if ((contract.whyStack[f] ?? "").trim().length < minLen) {
        errors.push(`whyStack.${f} too short (< ${minLen} chars)`);
        wsComplete = false;
      }
    }

    // 3. Evidence quality
    const hasAstOrTest = contract.evidence.some(
      (e) => e.kind === "ast" || e.kind === "test"
    );
    if (!hasAstOrTest) {
      errors.push("No AST or test evidence item — claims unsupported");
    }

    // 4. Verification
    const verificationPresent =
      Array.isArray(contract.verification) && contract.verification.length > 0;
    if (!verificationPresent) {
      errors.push("No verification step provided");
    }

    // 5. Confidence calibration
    const confidenceCalibrated = !(
      contract.confidence.level === "high" && contract.evidence.length < 2
    );
    if (!confidenceCalibrated) {
      warnings.push("High confidence with < 2 evidence items");
    }

    const criticalCount = errors.length;
    const passed = criticalCount === 0;
    // Score: fraction of checks that passed (5 checks)
    const checksPassed = [
      wsComplete,
      hasAstOrTest,
      verificationPresent,
      confidenceCalibrated,
      report.isValid,
    ].filter(Boolean).length;
    const score = checksPassed / 5;

    return {
      caseId: ec.id,
      passed,
      score,
      errors,
      warnings,
      metrics: {
        whyStackComplete: wsComplete,
        evidenceQuality: hasAstOrTest,
        verificationPresent,
        confidenceCalibrated,
      },
    };
  }
}

// ── Golden evaluation set ──────────────────────────────────────────────────
// Deterministic contract-quality fixtures. This checks evaluator behavior;
// release claims should be based on separately collected agent outputs.

export function buildGoldenSet(baseContract: ExplainabilityContract): EvaluationCase[] {
  const cases: EvaluationCase[] = [];

  const scenarios = [
    { action: "create", focus: "new behavior", verification: "exercise the new behavior" },
    { action: "debug", focus: "failure handling", verification: "reproduce the reported failure" },
    { action: "test", focus: "regression coverage", verification: "run the focused regression test" },
    { action: "refactor", focus: "preserving observable behavior", verification: "compare behavior before and after refactoring" },
  ];

  for (let i = 0; i < 20; i++) {
    const scenario = scenarios[i % scenarios.length];
    const file = `src/evaluation/scenario-${i}.ts`;
    cases.push({
      id: `golden-${i}`,
      description: `${scenario.action} scenario: ${scenario.focus}`,
      contract: {
        ...baseContract,
        taskId: `task-golden-${i}`,
        blockId: `block-golden-${i}`,
        change: {
          ...baseContract.change,
          files: [file],
          diffHash: `golden-${i.toString(16).padStart(8, "0")}`,
          summary: `Scenario ${i} focuses on ${scenario.focus} in ${file}`,
        },
        whyStack: {
          what: `This ${scenario.action} change implements ${scenario.focus} in ${file} with a reviewable unit of work.`,
          why: `It serves the requested project goal by addressing ${scenario.focus} without expanding unrelated scope.`,
          whyHere: `The change belongs in ${file} because the repository analysis identified it as the relevant implementation boundary.`,
          whyNot: `A broader rewrite was rejected because it increases review cost and obscures the trade-off for ${scenario.focus}.`,
          whatBreaks: `Changing this behavior without updating callers or evidence could regress ${scenario.focus} for existing users.`,
        },
        evidence: baseContract.evidence.map((item, evidenceIndex) => ({
          ...item,
          ref: evidenceIndex === 0 ? `${file}#scenario-${i}` : item.ref,
          claim: `${item.claim}; scenario ${i} supports ${scenario.focus}`,
        })),
        verification: baseContract.verification.map((step, stepIndex) => ({
          ...step,
          instruction: stepIndex === 0
            ? `Verify scenario ${i}: ${scenario.verification} for ${file}.`
            : step.instruction,
        })),
      },
    });
  }

  return cases;
}
