import {
  type LearningEvent,
  type LearningState,
  calculateMastery,
} from "@codedrona/contracts";

export class LearningStateEngine {
  private states = new Map<string, LearningState>();
  private events: LearningEvent[] = [];

  private getKey(workspaceId: string, userId: string, conceptId: string): string {
    return `${workspaceId}:${userId}:${conceptId}`;
  }

  public recordEvent(event: LearningEvent): LearningState {
    this.events.push(event);
    const key = this.getKey(event.workspaceId, event.userId, event.conceptId);
    let state = this.states.get(key);

    if (!state) {
      state = {
        conceptId: event.conceptId,
        userId: event.userId,
        workspaceId: event.workspaceId,
        exposure: 0,
        recall: 0,
        application: 0,
        prediction: 0,
        explanation: 0,
        confidence: 0,
        misconceptions: [],
        evidenceIds: [],
        updatedAt: event.timestamp,
      };
      this.states.set(key, state);
    }

    state.updatedAt = event.timestamp;
    state.evidenceIds.push(event.id);

    switch (event.kind) {
      case "seen":
        state.exposure += 1;
        break;
      case "explained":
        state.explanation = Math.min(1, state.explanation + 0.2);
        break;
      case "predicted":
        state.prediction = Math.min(1, state.prediction + 0.25);
        break;
      case "modified":
      case "tested":
        state.application = Math.min(1, state.application + 0.25);
        break;
      case "recalled":
        state.recall = Math.min(1, state.recall + 0.3);
        break;
      case "misconception-detected":
        if (typeof event.payload?.description === "string") {
          state.misconceptions.push(event.payload.description);
        }
        // Misconception reduces recall until re-verified
        state.recall = Math.max(0, state.recall - 0.2);
        break;
    }

    return state;
  }

  public getState(workspaceId: string, userId: string, conceptId: string): LearningState | undefined {
    return this.states.get(this.getKey(workspaceId, userId, conceptId));
  }

  public getMasteryScore(workspaceId: string, userId: string, conceptId: string): number {
    const state = this.getState(workspaceId, userId, conceptId);
    if (!state) return 0;
    return calculateMastery(state);
  }

  /**
   * Retrieves concepts scheduled for review or with low mastery (< 0.7)
   */
  public getReviewQueue(workspaceId: string, userId: string): Array<{ state: LearningState; mastery: number }> {
    const results: Array<{ state: LearningState; mastery: number }> = [];
    for (const state of this.states.values()) {
      if (state.workspaceId === workspaceId && state.userId === userId) {
        const mastery = calculateMastery(state);
        if (mastery < 0.7 || state.misconceptions.length > 0) {
          results.push({ state, mastery });
        }
      }
    }
    return results.sort((a, b) => a.mastery - b.mastery);
  }
}
