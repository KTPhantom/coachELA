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
  RUN_SANDBOX: "coach.runSandbox",
  DEBUG_ERROR: "coach.debugError",
  SET_API_KEY: "coach.setApiKey",
  CLEAR_API_KEY: "coach.clearApiKey",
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
  | { type: "settings.request"; payload?: Record<string, unknown> }
  | { type: "prediction.answer"; payload: { questionId: string; blockId: string; conceptId: string; answer: string } }
  | { type: "confidence.rate"; payload: { conceptId: string; rating: number } }
  | { type: "dashboard.request"; payload?: Record<string, unknown> }
  | { type: "review.start"; payload: { conceptId: string } }
  | { type: "graph.request"; payload?: { filterKind?: string; filterFile?: string; depth?: number } }
  | { type: "graph.nodeClick"; payload: { nodeId: string } }
  | { type: "sandbox.run"; payload: { taskId: string; blockId: string } }
  | { type: "debug.selectHypothesis"; payload: { hypothesisId: string } };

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
    }
  | {
      type: "prediction.question";
      payload: {
        questionId: string;
        blockId: string;
        conceptId: string;
        question: string;
        kind: string;
        difficulty: string;
        hint?: string;
      };
    }
  | {
      type: "prediction.feedback";
      payload: {
        questionId: string;
        isCorrect: boolean;
        feedback: string;
        misconception?: string;
      };
    }
  | {
      type: "dashboard.snapshot";
      payload: {
        totalConcepts: number;
        averageMastery: number;
        conceptsMastered: number;
        conceptsInProgress: number;
        conceptsNeedingReview: number;
        misconceptionCount: number;
        concepts: Array<{
          conceptId: string;
          name: string;
          mastery: number;
          exposure: number;
          misconceptionCount: number;
          needsReview: boolean;
          lastUpdated: string;
          prerequisiteIds: string[];
        }>;
      };
    }
  | {
      type: "graph.snapshot";
      payload: {
        nodes: Array<{
          id: string;
          kind: string;
          label: string;
          uri?: string;
          metadata: Record<string, unknown>;
        }>;
        edges: Array<{
          from: string;
          to: string;
          kind: string;
          evidence: string[];
        }>;
        totalNodes: number;
        totalEdges: number;
        appliedFilter?: { kind?: string; file?: string; depth?: number };
      };
    }
  | {
      type: "sandbox.result";
      payload: {
        taskId: string;
        blockId: string;
        passed: boolean;
        output: string;
        durationMs: number;
        reverted: boolean;
      };
    }
  | {
      type: "debug.hypotheses";
      payload: {
        diagnosticMessage: string;
        fileUri: string;
        hypotheses: Array<{
          id: string;
          rank: number;
          description: string;
          confidence: "low" | "medium" | "high";
          relatedAnchorIds: string[];
          relatedNodeIds: string[];
          suggestedExperiment: string;
        }>;
      };
    };

