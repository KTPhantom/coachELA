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
  REVERT_CHANGE: "coach.revertChange",
} as const;
export type CoachCommand = (typeof CoachCommands)[keyof typeof CoachCommands];

// Webview -> Extension Host action types
export type WebviewAction =
  | { type: "task.start"; payload: { prompt: string; fileUri?: string; selection?: string } }
  | { type: "plan.approve"; payload: { taskId: string } }
  | { type: "diff.approve"; payload: { taskId: string; blockId: string } }
  | { type: "diff.reject"; payload: { taskId: string; blockId: string; reason?: string } }
  | { type: "change.undo"; payload: { changeId: string } }
  | { type: "secrets.saveKey"; payload: { provider: string; apiKey: string } }
  | { type: "settings.request"; payload?: Record<string, unknown> };

// Extension Host -> Webview notification types
export type HostNotification =
  | {
      type: "state.updated";
      payload: {
        taskId?: string;
        state: string;
        plan?: Array<{ id: string; title: string; status: "pending" | "ready" | "applied" | "rejected" }>;
        activeBlockId?: string;
      };
    }
  | {
      type: "diff.preview";
      payload: {
        taskId: string;
        blockId: string;
        files: string[];
        diff: string;
        summary: string;
        whyStack: {
          what: string;
          why: string;
          whyHere: string;
          whyNot: string;
          whatBreaks: string;
        };
      };
    }
  | {
      type: "change.applied";
      payload: {
        changeId: string;
        blockId: string;
        files: string[];
        summary: string;
        canUndo: boolean;
      };
    }
  | {
      type: "change.reverted";
      payload: {
        changeId: string;
        message: string;
      };
    }
  | {
      type: "settings.status";
      payload: {
        providersConfigured: string[];
        activeModel: string;
      };
    }
  | {
      type: "error";
      payload: {
        message: string;
      };
    };

