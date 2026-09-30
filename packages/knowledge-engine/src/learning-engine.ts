import {
  type LearningEvent,
  type LearningState,
  calculateMastery,
} from "@codedrona/contracts";

/** Stored concept metadata extracted from ExplainabilityContract.concepts */
export interface ConceptMeta {
  id: string;
  name: string;
  prerequisiteIds: string[];
}

export interface ConceptSummary {
  conceptId: string;
  name: string;
  mastery: number;
  exposure: number;
  misconceptionCount: number;
  needsReview: boolean;
  lastUpdated: string;
  prerequisiteIds: string[];
}

export interface ReviewQueueItem {
  state: LearningState;
  mastery: number;
  /** True if the nextReviewAt timestamp has passed */
  isOverdue: boolean;
  /** Presence of unresolved misconceptions */
  hasMisconceptions: boolean;
}

export interface DashboardSnapshot {
  totalConcepts: number;
  averageMastery: number;
  conceptsMastered: number;
  conceptsInProgress: number;
  conceptsNeedingReview: number;
  misconceptionCount: number;
  reviewQueue: ReviewQueueItem[];
  concepts: ConceptSummary[];
}

/** Spaced-review intervals in milliseconds (Leitner-style buckets) */
const REVIEW_INTERVALS_MS = [
  1 * 60 * 60 * 1000,    // 1 hour   — mastery < 0.2
  8 * 60 * 60 * 1000,    // 8 hours  — mastery < 0.4
  24 * 60 * 60 * 1000,   // 1 day    — mastery < 0.6
  72 * 60 * 60 * 1000,   // 3 days   — mastery < 0.8
  168 * 60 * 60 * 1000,  // 7 days   — mastery >= 0.8
];

export class LearningStateEngine {
  private states = new Map<string, LearningState>();
  private events: LearningEvent[] = [];
  /** Concept taxonomy: id → metadata (name, prerequisites) */
  private conceptMeta = new Map<string, ConceptMeta>();

  private getKey(workspaceId: string, userId: string, conceptId: string): string {
    return `${workspaceId}:${userId}:${conceptId}`;
  }

  /**
   * Registers concept metadata (name, prerequisites) extracted from an
   * ExplainabilityContract. Called by AnchorManager on anchor creation.
   * Safe to call multiple times — merges prerequisiteIds and updates name.
   */
  public registerConcept(meta: ConceptMeta): void {
    const existing = this.conceptMeta.get(meta.id);
    if (!existing) {
      this.conceptMeta.set(meta.id, { ...meta });
    } else {
      // Merge prerequisite lists without duplicates
      const merged = Array.from(
        new Set([...existing.prerequisiteIds, ...meta.prerequisiteIds])
      );
      this.conceptMeta.set(meta.id, {
        id: meta.id,
        name: meta.name || existing.name,
        prerequisiteIds: merged,
      });
    }
  }

  /**
   * Returns registered concept metadata by id, or a minimal stub if unknown.
   */
  public getConceptMeta(conceptId: string): ConceptMeta {
    return (
      this.conceptMeta.get(conceptId) ?? {
        id: conceptId,
        name: conceptId,
        prerequisiteIds: [],
      }
    );
  }

  /** Returns all registered concept metadata entries. */
  public listConceptMeta(): ConceptMeta[] {
    return Array.from(this.conceptMeta.values());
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
        state.recall = Math.max(0, state.recall - 0.2);
        break;
    }

    // Schedule next review based on current mastery
    state.nextReviewAt = this._computeNextReview(state);

    return state;
  }

  /**
   * Records a user self-reported confidence rating (1-5 scale, normalized to 0-1).
   */
  public recordConfidence(
    workspaceId: string,
    userId: string,
    conceptId: string,
    rating: number
  ): LearningState | undefined {
    const key = this.getKey(workspaceId, userId, conceptId);
    const state = this.states.get(key);
    if (!state) return undefined;

    const normalized = Math.min(1, Math.max(0, (rating - 1) / 4));
    state.confidence = normalized;
    state.updatedAt = new Date().toISOString();
    state.nextReviewAt = this._computeNextReview(state);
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
   * Retrieves concepts scheduled for review, sorted by priority:
   * 1. Has unresolved misconceptions (highest urgency)
   * 2. nextReviewAt is overdue
   * 3. Low mastery ascending
   */
  public getReviewQueue(workspaceId: string, userId: string): ReviewQueueItem[] {
    const now = new Date().toISOString();
    const results: ReviewQueueItem[] = [];

    for (const state of this.states.values()) {
      if (state.workspaceId !== workspaceId || state.userId !== userId) continue;

      const mastery = calculateMastery(state);
      const isOverdue = !!(state.nextReviewAt && state.nextReviewAt <= now);
      const hasMisconceptions = state.misconceptions.length > 0;

      if (mastery < 0.7 || hasMisconceptions || isOverdue) {
        results.push({ state, mastery, isOverdue, hasMisconceptions });
      }
    }

    // Sort: misconceptions first, then overdue, then mastery ascending
    return results.sort((a, b) => {
      if (a.hasMisconceptions !== b.hasMisconceptions) {
        return a.hasMisconceptions ? -1 : 1;
      }
      if (a.isOverdue !== b.isOverdue) {
        return a.isOverdue ? -1 : 1;
      }
      return a.mastery - b.mastery;
    });
  }

  /**
   * Lists all tracked concepts with summary statistics for the dashboard.
   * Enriches each entry with concept taxonomy (name, prerequisites).
   */
  public listConcepts(workspaceId: string, userId: string): ConceptSummary[] {
    const summaries: ConceptSummary[] = [];
    const now = new Date().toISOString();
    for (const state of this.states.values()) {
      if (state.workspaceId === workspaceId && state.userId === userId) {
        const mastery = calculateMastery(state);
        const isDue = state.nextReviewAt ? state.nextReviewAt <= now : false;
        const meta = this.getConceptMeta(state.conceptId);
        summaries.push({
          conceptId: state.conceptId,
          name: meta.name,
          mastery,
          exposure: state.exposure,
          misconceptionCount: state.misconceptions.length,
          needsReview: mastery < 0.7 || state.misconceptions.length > 0 || isDue,
          lastUpdated: state.updatedAt,
          prerequisiteIds: meta.prerequisiteIds,
        });
      }
    }
    return summaries.sort((a, b) => a.mastery - b.mastery);
  }

  /**
   * Produces a complete snapshot for the Learning Dashboard.
   */
  public getDashboard(workspaceId: string, userId: string): DashboardSnapshot {
    const concepts = this.listConcepts(workspaceId, userId);
    const reviewQueue = this.getReviewQueue(workspaceId, userId);

    const totalConcepts = concepts.length;
    const conceptsMastered = concepts.filter((c) => c.mastery >= 0.7).length;
    const conceptsNeedingReview = concepts.filter((c) => c.needsReview).length;
    const conceptsInProgress = totalConcepts - conceptsMastered;
    const misconceptionCount = concepts.reduce((sum, c) => sum + c.misconceptionCount, 0);
    const averageMastery =
      totalConcepts > 0
        ? Number((concepts.reduce((sum, c) => sum + c.mastery, 0) / totalConcepts).toFixed(3))
        : 0;

    return {
      totalConcepts,
      averageMastery,
      conceptsMastered,
      conceptsInProgress,
      conceptsNeedingReview,
      misconceptionCount,
      reviewQueue,
      concepts,
    };
  }

  public getEvents(workspaceId: string): LearningEvent[] {
    return this.events.filter((e) => e.workspaceId === workspaceId);
  }

  /**
   * Computes the next review timestamp using a Leitner-style spaced interval.
   * Higher mastery → longer interval before next review.
   */
  private _computeNextReview(state: LearningState): string {
    const mastery = calculateMastery(state);
    let bucketIndex: number;
    if (mastery < 0.2) bucketIndex = 0;
    else if (mastery < 0.4) bucketIndex = 1;
    else if (mastery < 0.6) bucketIndex = 2;
    else if (mastery < 0.8) bucketIndex = 3;
    else bucketIndex = 4;

    // Misconceptions shorten the interval
    if (state.misconceptions.length > 0) {
      bucketIndex = Math.max(0, bucketIndex - 1);
    }

    const intervalMs = REVIEW_INTERVALS_MS[bucketIndex];
    return new Date(Date.now() + intervalMs).toISOString();
  }
}
