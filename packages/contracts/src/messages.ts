import type { GuidedAction, GuidedSessionView, RevealMode } from "./guided.js";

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
  RESUME_SESSION: "coach.resumeSession",
  DELETE_SAVED_SESSIONS: "coach.deleteSavedSessions",
} as const;
export type CoachCommand = (typeof CoachCommands)[keyof typeof CoachCommands];

// Webview -> Extension Host action types
export type WebviewAction =
  | { type: "task.start"; payload: { prompt: string; mode?: RevealMode } }
  | { type: "guided.action"; payload: { sessionId: string; action: GuidedAction } }
  /** Write it myself: open the scratch editor for the current piece. */
  | { type: "guided.writeMyself"; payload: { sessionId: string; pieceId: string } }
  /** Pick a saved session to resume (spec §13 P1). */
  | { type: "session.resume" }
  | { type: "change.undo"; payload: { changeId: string } }
  | { type: "prediction.answer"; payload: { questionId: string; blockId: string; conceptId: string; answer: string } }
  | { type: "dashboard.request"; payload?: Record<string, unknown> }
  | { type: "graph.request"; payload?: { filterKind?: string; filterFile?: string; depth?: number } }
  | { type: "graph.nodeClick"; payload: { nodeId: string } };

// Extension Host -> Webview notification types
export type HostNotification =
  | { type: "guided.session"; payload: { view: GuidedSessionView } }
  | { type: "guided.progress"; payload: { stage: string } }
  /** How many saved sessions can be resumed. */
  | { type: "guided.saved"; payload: { count: number } }
  | {
      type: "state.updated";
      payload: { state: string };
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
    };
