import { z } from "zod";

export const LearningEventKindSchema = z.enum([
  "seen",
  "explained",
  "predicted",
  "modified",
  "tested",
  "recalled",
  "misconception-detected",
]);
export type LearningEventKind = z.infer<typeof LearningEventKindSchema>;

export const LearningEventSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  conceptId: stringOrEmpty(),
  kind: LearningEventKindSchema,
  payload: z.record(z.unknown()).default({}),
  timestamp: z.string(),
});
function stringOrEmpty() {
  return z.string();
}
export type LearningEvent = z.infer<typeof LearningEventSchema>;

export const LearningStateSchema = z.object({
  conceptId: z.string(),
  userId: z.string(),
  workspaceId: z.string(),
  exposure: z.number().min(0).default(0),
  recall: z.number().min(0).max(1).default(0),
  application: z.number().min(0).max(1).default(0),
  prediction: z.number().min(0).max(1).default(0),
  explanation: z.number().min(0).max(1).default(0),
  confidence: z.number().min(0).max(1).default(0),
  misconceptions: z.array(z.string()).default([]),
  nextReviewAt: z.string().optional(),
  evidenceIds: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type LearningState = z.infer<typeof LearningStateSchema>;

/**
 * Calculates concept mastery score according to the CodeDrona heuristic:
 * mastery = 0.25*recall + 0.25*application + 0.20*prediction + 0.15*explanation + 0.15*confidence
 */
export function calculateMastery(state: Pick<LearningState, "recall" | "application" | "prediction" | "explanation" | "confidence">): number {
  const mastery = (
    0.25 * (state.recall ?? 0) +
    0.25 * (state.application ?? 0) +
    0.20 * (state.prediction ?? 0) +
    0.15 * (state.explanation ?? 0) +
    0.15 * (state.confidence ?? 0)
  );
  return Math.min(1, Math.max(0, Number(mastery.toFixed(4))));
}
