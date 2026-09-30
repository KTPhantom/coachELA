import { describe, it, expect } from "vitest";
import {
  LearningStateEngine,
  PredictionEngine,
} from "../packages/knowledge-engine/src/index.js";
import { sampleValidContract } from "../packages/test-fixtures/src/index.js";

describe("M3 - Prediction Engine", () => {
  const engine = new PredictionEngine();

  it("should generate behavior, failure, and alternative questions from ExplainabilityContract", () => {
    const questions = engine.generateQuestions(sampleValidContract);

    expect(questions.length).toBeGreaterThanOrEqual(2);

    const behaviorQ = questions.find((q) => q.kind === "behavior");
    expect(behaviorQ).toBeDefined();
    expect(behaviorQ?.expectedInsight).toBe(sampleValidContract.whyStack.what);
    expect(behaviorQ?.hint).toContain(sampleValidContract.whyStack.what.slice(0, 40));

    const failureQ = questions.find((q) => q.kind === "failure");
    expect(failureQ).toBeDefined();
    expect(failureQ?.expectedInsight).toBe(sampleValidContract.whyStack.whatBreaks);

    const altQ = questions.find((q) => q.kind === "alternative");
    expect(altQ).toBeDefined();
    expect(altQ?.expectedInsight).toBe(sampleValidContract.whyStack.whyNot);
  });

  it("should evaluate a high-overlap answer as correct", () => {
    const questions = engine.generateQuestions(sampleValidContract);
    const behaviorQ = questions[0];

    // Answer contains key phrases from the expected insight (matches sampleValidContract.whyStack.what)
    const userAnswer = "This throws an error if the divisor is zero instead of returning NaN or Infinity to the caller.";
    const result = engine.evaluateAnswer(behaviorQ, userAnswer);

    expect(result.isCorrect).toBe(true);
    expect(result.feedback).toContain("captured the key insight");
    expect(result.misconception).toBeUndefined();
  });

  it("should evaluate an incorrect answer and extract a misconception", () => {
    const questions = engine.generateQuestions(sampleValidContract);
    const failureQ = questions.find((q) => q.kind === "failure")!;

    const incorrectAnswer = "It will just send a 200 OK with null body to the user without any error.";
    const result = engine.evaluateAnswer(failureQ, incorrectAnswer);

    expect(result.isCorrect).toBe(false);
    expect(result.feedback).toContain("Not quite");
    expect(result.misconception).toBeDefined();
    expect(result.misconception).toContain("User believed");
  });
});

describe("M3 - Learning State Engine & Mastery Scoring", () => {
  const workspaceId = "ws-test";
  const userId = "user-123";
  const conceptId = "jwt-refresh-rotation";

  it("should initialize state and record learning events", () => {
    const engine = new LearningStateEngine();

    // 1. Initial exposure (seen)
    const s1 = engine.recordEvent({
      id: "evt-1",
      workspaceId,
      userId,
      conceptId,
      kind: "seen",
      payload: {},
      timestamp: new Date().toISOString(),
    });

    expect(s1.exposure).toBe(1);
    expect(engine.getMasteryScore(workspaceId, userId, conceptId)).toBe(0);

    // 2. Explanation read
    const s2 = engine.recordEvent({
      id: "evt-2",
      workspaceId,
      userId,
      conceptId,
      kind: "explained",
      payload: {},
      timestamp: new Date().toISOString(),
    });

    expect(s2.explanation).toBeCloseTo(0.2);

    // 3. Prediction made
    const s3 = engine.recordEvent({
      id: "evt-3",
      workspaceId,
      userId,
      conceptId,
      kind: "predicted",
      payload: { correct: true },
      timestamp: new Date().toISOString(),
    });

    expect(s3.prediction).toBeCloseTo(0.25);

    // 4. Code applied/modified
    const s4 = engine.recordEvent({
      id: "evt-4",
      workspaceId,
      userId,
      conceptId,
      kind: "modified",
      payload: {},
      timestamp: new Date().toISOString(),
    });

    expect(s4.application).toBeCloseTo(0.25);

    // Check weighted mastery score:
    // mastery = 0.25*recall(0) + 0.25*app(0.25) + 0.20*pred(0.25) + 0.15*expl(0.20) + 0.15*conf(0)
    //         = 0 + 0.0625 + 0.05 + 0.03 + 0 = 0.1425
    const score = engine.getMasteryScore(workspaceId, userId, conceptId);
    expect(score).toBeCloseTo(0.1425);
  });

  it("should penalize recall and flag concept for review when misconception is detected", () => {
    const engine = new LearningStateEngine();

    // First boost recall
    engine.recordEvent({
      id: "evt-recall",
      workspaceId,
      userId,
      conceptId,
      kind: "recalled",
      payload: {},
      timestamp: new Date().toISOString(),
    });

    const beforeScore = engine.getMasteryScore(workspaceId, userId, conceptId);

    // Now record misconception
    engine.recordEvent({
      id: "evt-misc",
      workspaceId,
      userId,
      conceptId,
      kind: "misconception-detected",
      payload: { description: "Believed refresh tokens never expire." },
      timestamp: new Date().toISOString(),
    });

    const state = engine.getState(workspaceId, userId, conceptId);
    expect(state?.misconceptions).toContain("Believed refresh tokens never expire.");
    expect(state?.recall).toBeCloseTo(0.1); // 0.3 - 0.2 = 0.1
    expect(engine.getMasteryScore(workspaceId, userId, conceptId)).toBeLessThan(beforeScore);

    // Should be in review queue
    const queue = engine.getReviewQueue(workspaceId, userId);
    expect(queue.some((item) => item.state.conceptId === conceptId)).toBe(true);
  });

  it("should record confidence rating and reflect in mastery score", () => {
    const engine = new LearningStateEngine();

    engine.recordEvent({
      id: "evt-seen",
      workspaceId,
      userId,
      conceptId,
      kind: "seen",
      payload: {},
      timestamp: new Date().toISOString(),
    });

    // Rate confidence 5/5 -> normalized to 1.0
    const state = engine.recordConfidence(workspaceId, userId, conceptId, 5);
    expect(state?.confidence).toBe(1.0);

    const score = engine.getMasteryScore(workspaceId, userId, conceptId);
    // 0.15 * 1.0 = 0.15
    expect(score).toBeCloseTo(0.15);
  });

  it("should generate a complete dashboard snapshot", () => {
    const engine = new LearningStateEngine();

    // Concept A: High mastery
    engine.recordEvent({
      id: "a-seen",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "seen",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-app1",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "modified",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-app2",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "modified",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-app3",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "modified",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-app4",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "modified",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-rec1",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "recalled",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-rec2",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "recalled",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-rec3",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "recalled",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-pred",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "predicted",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "a-expl",
      workspaceId,
      userId,
      conceptId: "async-await",
      kind: "explained",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordConfidence(workspaceId, userId, "async-await", 5);

    // Concept B: Low mastery with misconception
    engine.recordEvent({
      id: "b-seen",
      workspaceId,
      userId,
      conceptId: "sql-injection",
      kind: "seen",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    engine.recordEvent({
      id: "b-misc",
      workspaceId,
      userId,
      conceptId: "sql-injection",
      kind: "misconception-detected",
      payload: { description: "Thought escaping regex prevents all injection" },
      timestamp: new Date().toISOString(),
    });

    const dashboard = engine.getDashboard(workspaceId, userId);

    expect(dashboard.totalConcepts).toBe(2);
    expect(dashboard.conceptsMastered).toBe(1); // async-await >= 0.7
    expect(dashboard.conceptsInProgress).toBe(1);
    expect(dashboard.conceptsNeedingReview).toBeGreaterThanOrEqual(1);
    expect(dashboard.misconceptionCount).toBe(1);
    expect(dashboard.averageMastery).toBeGreaterThan(0);
    expect(dashboard.reviewQueue.length).toBeGreaterThanOrEqual(1);
  });
});
