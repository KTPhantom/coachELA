import type { ExplainabilityContract } from "@codedrona/contracts";

export interface PredictionQuestion {
  id: string;
  blockId: string;
  conceptId: string;
  question: string;
  kind: "behavior" | "failure" | "alternative" | "dependency";
  difficulty: "easy" | "medium" | "hard";
  hint?: string;
  expectedInsight: string;
}

export interface PredictionAnswer {
  questionId: string;
  blockId: string;
  conceptId: string;
  userAnswer: string;
  isCorrect: boolean;
  feedback: string;
  misconception?: string;
  timestamp: string;
}

/**
 * Generates pedagogically targeted prediction questions from an ExplainabilityContract.
 *
 * Design rationale: The product spec mandates "one meaningful question per block"
 * (Section 12, Overwhelming UX mitigation). Each question type maps directly to a
 * Why Stack dimension, ensuring the user is tested on project-specific reasoning
 * rather than generic trivia.
 */
export class PredictionEngine {
  /**
   * Generates prediction questions from an ExplainabilityContract.
   * Returns 1-3 questions depending on contract richness.
   */
  public generateQuestions(contract: ExplainabilityContract): PredictionQuestion[] {
    const questions: PredictionQuestion[] = [];
    const baseId = `pred-${contract.blockId}-${Date.now()}`;

    // 1. Behavior prediction (maps to whyStack.what)
    questions.push({
      id: `${baseId}-behavior`,
      blockId: contract.blockId,
      conceptId: contract.concepts[0]?.id ?? "general",
      question: `What will happen when this block executes? Describe the expected output or state change.`,
      kind: "behavior",
      difficulty: "easy",
      hint: `Focus on: ${contract.whyStack.what.slice(0, 80)}`,
      expectedInsight: contract.whyStack.what,
    });

    // 2. Failure prediction (maps to whyStack.whatBreaks)
    if (contract.whyStack.whatBreaks.length > 10) {
      questions.push({
        id: `${baseId}-failure`,
        blockId: contract.blockId,
        conceptId: contract.concepts[0]?.id ?? "general",
        question: `What would break or fail if this block were removed or its key invariant changed?`,
        kind: "failure",
        difficulty: "medium",
        hint: contract.risks.length > 0
          ? `Consider risk: ${contract.risks[0].description.slice(0, 60)}`
          : undefined,
        expectedInsight: contract.whyStack.whatBreaks,
      });
    }

    // 3. Alternative reasoning (maps to whyStack.whyNot)
    if (contract.whyStack.whyNot.length > 10) {
      questions.push({
        id: `${baseId}-alternative`,
        blockId: contract.blockId,
        conceptId: contract.concepts[0]?.id ?? "general",
        question: `Can you name an alternative approach that was rejected? Why was it not chosen?`,
        kind: "alternative",
        difficulty: "hard",
        expectedInsight: contract.whyStack.whyNot,
      });
    }

    return questions;
  }

  /**
   * Evaluates a user's prediction answer against the expected insight.
   * Uses keyword overlap as a simple heuristic; a real implementation would
   * use the LLM provider for semantic similarity.
   */
  public evaluateAnswer(
    question: PredictionQuestion,
    userAnswer: string
  ): PredictionAnswer {
    const normalizedAnswer = userAnswer.toLowerCase().trim();
    const normalizedExpected = question.expectedInsight.toLowerCase();

    // Extract significant keywords (>3 chars) from the expected insight
    const expectedKeywords = normalizedExpected
      .split(/\W+/)
      .filter((w) => w.length > 3);

    const matchedKeywords = expectedKeywords.filter((kw) =>
      normalizedAnswer.includes(kw)
    );

    const overlapRatio =
      expectedKeywords.length > 0
        ? matchedKeywords.length / expectedKeywords.length
        : 0;

    const isCorrect = overlapRatio >= 0.3;

    let feedback: string;
    let misconception: string | undefined;

    if (isCorrect && overlapRatio >= 0.6) {
      feedback = `Excellent! You captured the key insight. ${question.expectedInsight}`;
    } else if (isCorrect) {
      feedback = `Good start. The full picture: ${question.expectedInsight}`;
    } else {
      feedback = `Not quite. Here's what this block actually does: ${question.expectedInsight}`;
      if (normalizedAnswer.length > 5) {
        misconception = `User believed: "${userAnswer.slice(0, 120)}" — actual: "${question.expectedInsight.slice(0, 120)}"`;
      }
    }

    return {
      questionId: question.id,
      blockId: question.blockId,
      conceptId: question.conceptId,
      userAnswer,
      isCorrect,
      feedback,
      misconception,
      timestamp: new Date().toISOString(),
    };
  }
}
