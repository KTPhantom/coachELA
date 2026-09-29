import {
  ExplainabilityContractSchema,
  type ExplainabilityContract,
} from "@codedrona/contracts";

export interface ContractValidationReport {
  isValid: boolean;
  errors: string[];
  warnings: string[];
}

const VAGUE_PHRASES = [
  "fixed code",
  "updated code",
  "makes it work",
  "added feature",
  "refactored",
  "improved performance",
  "bug fix",
];

export class ContractValidator {
  /**
   * Deterministically validates an ExplainabilityContract against
   * structural schema constraints and semantic explainability rules.
   */
  public validate(candidate: unknown): ContractValidationReport {
    const errors: string[] = [];
    const warnings: string[] = [];

    const parseResult = ExplainabilityContractSchema.safeParse(candidate);
    if (!parseResult.success) {
      for (const issue of parseResult.error.issues) {
        errors.push(`[${issue.path.join(".")}] ${issue.message}`);
      }
      return { isValid: false, errors, warnings };
    }

    const contract: ExplainabilityContract = parseResult.data;

    // Why Stack semantic quality checks
    const whyFields: (keyof typeof contract.whyStack)[] = [
      "what",
      "why",
      "whyHere",
      "whyNot",
      "whatBreaks",
    ];

    for (const field of whyFields) {
      const text = contract.whyStack[field].trim().toLowerCase();
      if (text.length < 10) {
        errors.push(`whyStack.${field} is too brief (< 10 chars). Must provide concrete context.`);
      }
      for (const vague of VAGUE_PHRASES) {
        if (text === vague || text.startsWith(vague + " ") || text.endsWith(" " + vague)) {
          errors.push(`whyStack.${field} contains vague text ("${vague}"). Must cite project-specific reasoning.`);
        }
      }
    }

    // Evidence checks
    if (!contract.evidence || contract.evidence.length === 0) {
      errors.push("At least one piece of evidence is required to justify changes.");
    } else {
      for (let i = 0; i < contract.evidence.length; i++) {
        const item = contract.evidence[i];
        if (!item.ref || item.ref.trim().length === 0) {
          errors.push(`evidence[${i}].ref cannot be empty.`);
        }
        if (!item.claim || item.claim.trim().length < 5) {
          errors.push(`evidence[${i}].claim must clearly state what assertion is verified.`);
        }
      }
    }

    // Verification check
    if (!contract.verification || contract.verification.length === 0) {
      errors.push("At least one verification instruction is required.");
    }

    // Confidence calibration warning
    if (contract.confidence.level === "high" && contract.evidence.length < 2) {
      warnings.push("High confidence claimed with fewer than 2 pieces of supporting evidence.");
    }

    return {
      isValid: errors.length === 0,
      errors,
      warnings,
    };
  }
}
