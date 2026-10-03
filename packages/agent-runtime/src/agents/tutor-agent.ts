import type { Agent, AgentResult, RunContext, ExplainabilityContract } from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";
import type { LearningState } from "@codedrona/contracts";

export interface TutorInput {
  contract: ExplainabilityContract;
  /** Current learning state for the primary concept in this block.
   *  Pass undefined when the user has never encountered this concept. */
  learningState?: LearningState;
  userId: string;
  workspaceId: string;
}

export interface TutorQuestion {
  id: string;
  conceptId: string;
  question: string;
  kind: "behavior" | "failure" | "alternative" | "dependency";
  difficulty: "easy" | "medium" | "hard";
  hint?: string;
  expectedInsight: string;
}

export interface TutorOutput {
  question: TutorQuestion;
  /** True when the difficulty was reduced due to low prior mastery */
  adaptedDifficulty: boolean;
  /** Misconceptions from prior learning that are relevant to this block */
  priorMisconceptions: string[];
}

/**
 * TutorAgent generates an adaptive prediction question after a block is
 * applied.  It reads the developer's learning state to calibrate difficulty:
 *
 *   mastery < 0.3 → easy question (behaviour only, includes hint)
 *   mastery < 0.6 → medium question (failure mode)
 *   mastery >= 0.6 → hard question (alternative reasoning)
 *
 * When no learning state is available, defaults to easy with a hint.
 */
export class TutorAgent
  implements Agent<TutorInput, AgentResult<TutorOutput>>
{
  public name = AgentName.TUTOR;

  public async run(
    input: TutorInput,
    _ctx: RunContext
  ): Promise<AgentResult<TutorOutput>> {
    const start = Date.now();
    const { contract, learningState } = input;

    const mastery = this._computeMastery(learningState);
    const primaryConcept = contract.concepts[0];
    const conceptId = primaryConcept?.id ?? "general";

    const { difficulty, adaptedDifficulty } = this._selectDifficulty(mastery, learningState);
    const question = this._buildQuestion(contract, conceptId, difficulty);
    const priorMisconceptions = learningState?.misconceptions ?? [];

    const output: TutorOutput = { question, adaptedDifficulty, priorMisconceptions };

    return {
      status: "success",
      value: output,
      evidence: [
        {
          kind: "docs",
          ref: contract.change.files[0] ?? "workspace",
          claim: `Tutor question generated at difficulty="${difficulty}" based on mastery=${mastery.toFixed(2)}`,
        },
      ],
      uncertainty: priorMisconceptions.map((m) => `Prior misconception: ${m}`),
      nextQuestions: [question.question],
      mutations: [],
      trace: { agent: this.name, durationMs: Date.now() - start },
    };
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private _computeMastery(state?: LearningState): number {
    if (!state) return 0;
    return (
      0.25 * (state.recall ?? 0) +
      0.25 * (state.application ?? 0) +
      0.20 * (state.prediction ?? 0) +
      0.15 * (state.explanation ?? 0) +
      0.15 * (state.confidence ?? 0)
    );
  }

  private _selectDifficulty(
    mastery: number,
    state?: LearningState
  ): { difficulty: TutorQuestion["difficulty"]; adaptedDifficulty: boolean } {
    const hasMisconceptions = (state?.misconceptions?.length ?? 0) > 0;

    if (mastery < 0.3 || hasMisconceptions) {
      return { difficulty: "easy", adaptedDifficulty: mastery >= 0.3 || hasMisconceptions };
    }
    if (mastery < 0.6) {
      return { difficulty: "medium", adaptedDifficulty: false };
    }
    return { difficulty: "hard", adaptedDifficulty: false };
  }

  private _buildQuestion(
    contract: ExplainabilityContract,
    conceptId: string,
    difficulty: TutorQuestion["difficulty"]
  ): TutorQuestion {
    const base = `pred-${contract.blockId}-${Date.now()}`;

    if (difficulty === "easy") {
      return {
        id: `${base}-easy`,
        conceptId,
        question: "What will happen when this block executes? Describe the expected output or state change.",
        kind: "behavior",
        difficulty: "easy",
        hint: `Think about: ${contract.whyStack.what.slice(0, 80)}`,
        expectedInsight: contract.whyStack.what,
      };
    }

    if (difficulty === "medium") {
      return {
        id: `${base}-medium`,
        conceptId,
        question: "What would break or fail if the key invariant of this block were changed or removed?",
        kind: "failure",
        difficulty: "medium",
        hint: contract.risks.length > 0
          ? `Consider: ${contract.risks[0].description.slice(0, 60)}`
          : undefined,
        expectedInsight: contract.whyStack.whatBreaks,
      };
    }

    return {
      id: `${base}-hard`,
      conceptId,
      question: "Name an alternative approach that was considered but rejected. Why was it not chosen?",
      kind: "alternative",
      difficulty: "hard",
      expectedInsight: contract.whyStack.whyNot,
    };
  }
}
