import { z } from "zod";

export const MessageSchema = z.object({
  type: z.string(),
  requestId: z.string(),
  schemaVersion: z.literal(1),
  payload: z.unknown(),
});
export type Message<T = unknown> = {
  type: string;
  requestId: string;
  schemaVersion: 1;
  payload: T;
};

export const CoachCommands = {
  START_TASK: "coach.startTask",
  EXPLAIN_SELECTION: "coach.explainSelection",
  REVIEW_DIFF: "coach.reviewDiff",
  OPEN_ANCHOR: "coach.openAnchor",
  RUN_PREDICTION: "coach.runPrediction",
  REFRESH_GRAPH: "coach.refreshGraph",
  EXPORT_LEARNING_DATA: "coach.exportLearningData",
} as const;
export type CoachCommand = (typeof CoachCommands)[keyof typeof CoachCommands];
