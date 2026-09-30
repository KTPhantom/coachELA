import { describe, it, expect, beforeEach } from "vitest";
import {
  LearningStateEngine,
  PredictionEngine,
  AnchorManager,
  type ReviewQueueItem,
} from "../packages/knowledge-engine/src/index.js";
import { sampleValidContract } from "../packages/test-fixtures/src/index.js";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const WS = "ws-test";
const USER = "user-123";

function makeEvent(
  id: string,
  conceptId: string,
  kind: import("../packages/contracts/src/learning.js").LearningEventKind,
  payload: Record<string, unknown> = {}
): import("../packages/contracts/src/learning.js").LearningEvent {
  return {
    id,
    workspaceId: WS,
    userId: USER,
    conceptId,
    kind,
    payload,
    timestamp: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Suite 1: PredictionEngine
// ─────────────────────────────────────────────────────────────────────────────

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

    // Answer contains key phrases from sampleValidContract.whyStack.what
    const userAnswer =
      "This throws an error if the divisor is zero instead of returning NaN or Infinity to the caller.";
    const result = engine.evaluateAnswer(behaviorQ, userAnswer);

    expect(result.isCorrect).toBe(true);
    expect(result.feedback).toContain("captured the key insight");
    expect(result.misconception).toBeUndefined();
  });

  it("should evaluate an incorrect answer and extract a misconception", () => {
    const questions = engine.generateQuestions(sampleValidContract);
    const failureQ = questions.find((q) => q.kind === "failure")!;

    const incorrectAnswer =
      "It will just send a 200 OK with null body to the user without any error.";
    const result = engine.evaluateAnswer(failureQ, incorrectAnswer);

    expect(result.isCorrect).toBe(false);
    expect(result.feedback).toContain("Not quite");
    expect(result.misconception).toBeDefined();
    expect(result.misconception).toContain("User believed");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 2: LearningStateEngine — event sourcing & mastery scoring
// ─────────────────────────────────────────────────────────────────────────────

describe("M3 - Learning State Engine & Mastery Scoring", () => {
  const conceptId = "jwt-refresh-rotation";

  it("should initialize state and record learning events", () => {
    const engine = new LearningStateEngine();

    const s1 = engine.recordEvent(makeEvent("evt-1", conceptId, "seen"));
    expect(s1.exposure).toBe(1);
    expect(engine.getMasteryScore(WS, USER, conceptId)).toBe(0);

    const s2 = engine.recordEvent(makeEvent("evt-2", conceptId, "explained"));
    expect(s2.explanation).toBeCloseTo(0.2);

    const s3 = engine.recordEvent(
      makeEvent("evt-3", conceptId, "predicted", { correct: true })
    );
    expect(s3.prediction).toBeCloseTo(0.25);

    const s4 = engine.recordEvent(makeEvent("evt-4", conceptId, "modified"));
    expect(s4.application).toBeCloseTo(0.25);

    // mastery = 0.25*recall(0) + 0.25*app(0.25) + 0.20*pred(0.25)
    //         + 0.15*expl(0.20) + 0.15*conf(0)
    //         = 0 + 0.0625 + 0.05 + 0.03 + 0 = 0.1425
    const score = engine.getMasteryScore(WS, USER, conceptId);
    expect(score).toBeCloseTo(0.1425);
  });

  it("should penalize recall and flag concept for review when misconception is detected", () => {
    const engine = new LearningStateEngine();

    engine.recordEvent(makeEvent("evt-recall", conceptId, "recalled"));
    const beforeScore = engine.getMasteryScore(WS, USER, conceptId);

    engine.recordEvent(
      makeEvent("evt-misc", conceptId, "misconception-detected", {
        description: "Believed refresh tokens never expire.",
      })
    );

    const state = engine.getState(WS, USER, conceptId);
    expect(state?.misconceptions).toContain("Believed refresh tokens never expire.");
    expect(state?.recall).toBeCloseTo(0.1); // 0.3 - 0.2 = 0.1
    expect(engine.getMasteryScore(WS, USER, conceptId)).toBeLessThan(beforeScore);

    const queue = engine.getReviewQueue(WS, USER);
    expect(queue.some((item) => item.state.conceptId === conceptId)).toBe(true);
  });

  it("should record confidence rating and reflect in mastery score", () => {
    const engine = new LearningStateEngine();

    engine.recordEvent(makeEvent("evt-seen", conceptId, "seen"));

    // Rate confidence 5/5 → normalized to 1.0
    const state = engine.recordConfidence(WS, USER, conceptId, 5);
    expect(state?.confidence).toBe(1.0);

    const score = engine.getMasteryScore(WS, USER, conceptId);
    // 0.15 * 1.0 = 0.15
    expect(score).toBeCloseTo(0.15);
  });

  it("should generate a complete dashboard snapshot", () => {
    const engine = new LearningStateEngine();

    // Concept A: drive toward high mastery
    const aEvents = [
      makeEvent("a-seen", "async-await", "seen"),
      makeEvent("a-app1", "async-await", "modified"),
      makeEvent("a-app2", "async-await", "modified"),
      makeEvent("a-app3", "async-await", "modified"),
      makeEvent("a-app4", "async-await", "modified"),
      makeEvent("a-rec1", "async-await", "recalled"),
      makeEvent("a-rec2", "async-await", "recalled"),
      makeEvent("a-rec3", "async-await", "recalled"),
      makeEvent("a-pred", "async-await", "predicted"),
      makeEvent("a-expl", "async-await", "explained"),
    ];
    for (const e of aEvents) engine.recordEvent(e);
    engine.recordConfidence(WS, USER, "async-await", 5);

    // Concept B: low mastery with misconception
    engine.recordEvent(makeEvent("b-seen", "sql-injection", "seen"));
    engine.recordEvent(
      makeEvent("b-misc", "sql-injection", "misconception-detected", {
        description: "Thought escaping regex prevents all injection",
      })
    );

    const dashboard = engine.getDashboard(WS, USER);

    expect(dashboard.totalConcepts).toBe(2);
    expect(dashboard.conceptsMastered).toBe(1); // async-await >= 0.7
    expect(dashboard.conceptsInProgress).toBe(1);
    expect(dashboard.conceptsNeedingReview).toBeGreaterThanOrEqual(1);
    expect(dashboard.misconceptionCount).toBe(1);
    expect(dashboard.averageMastery).toBeGreaterThan(0);
    expect(dashboard.reviewQueue.length).toBeGreaterThanOrEqual(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 3: Concept Taxonomy
// ─────────────────────────────────────────────────────────────────────────────

describe("M3 - Concept Taxonomy", () => {
  it("should store concept name and prerequisiteIds via registerConcept", () => {
    const engine = new LearningStateEngine();

    engine.registerConcept({
      id: "jwt-auth",
      name: "JWT Authentication",
      prerequisiteIds: ["http-basics", "cryptography"],
    });

    const meta = engine.getConceptMeta("jwt-auth");
    expect(meta.name).toBe("JWT Authentication");
    expect(meta.prerequisiteIds).toContain("http-basics");
    expect(meta.prerequisiteIds).toContain("cryptography");
  });

  it("should merge prerequisiteIds when registerConcept is called again for the same concept", () => {
    const engine = new LearningStateEngine();

    engine.registerConcept({
      id: "async-await",
      name: "Async/Await",
      prerequisiteIds: ["promises"],
    });
    engine.registerConcept({
      id: "async-await",
      name: "Async/Await",
      prerequisiteIds: ["event-loop"],
    });

    const meta = engine.getConceptMeta("async-await");
    expect(meta.prerequisiteIds).toContain("promises");
    expect(meta.prerequisiteIds).toContain("event-loop");
    // No duplicates
    const unique = new Set(meta.prerequisiteIds);
    expect(unique.size).toBe(meta.prerequisiteIds.length);
  });

  it("should return a stub when concept has not been registered", () => {
    const engine = new LearningStateEngine();

    const meta = engine.getConceptMeta("unknown-concept");
    expect(meta.id).toBe("unknown-concept");
    expect(meta.name).toBe("unknown-concept");
    expect(meta.prerequisiteIds).toEqual([]);
  });

  it("should list all registered concept metadata", () => {
    const engine = new LearningStateEngine();

    engine.registerConcept({ id: "a", name: "Alpha", prerequisiteIds: [] });
    engine.registerConcept({ id: "b", name: "Beta", prerequisiteIds: ["a"] });

    const all = engine.listConceptMeta();
    expect(all.length).toBe(2);
    expect(all.map((m) => m.id)).toContain("a");
    expect(all.map((m) => m.id)).toContain("b");
  });

  it("should enrich ConceptSummary with name and prerequisiteIds from taxonomy", () => {
    const engine = new LearningStateEngine();

    engine.registerConcept({
      id: "invariants",
      name: "Class Invariants & Defensive Programming",
      prerequisiteIds: ["basic-functions", "error-handling"],
    });
    engine.recordEvent(makeEvent("e1", "invariants", "seen"));

    const dashboard = engine.getDashboard(WS, USER);
    const summary = dashboard.concepts.find((c) => c.conceptId === "invariants");

    expect(summary).toBeDefined();
    expect(summary?.name).toBe("Class Invariants & Defensive Programming");
    expect(summary?.prerequisiteIds).toContain("basic-functions");
    expect(summary?.prerequisiteIds).toContain("error-handling");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 4: Spaced-Review Queue — priority ordering
// ─────────────────────────────────────────────────────────────────────────────

describe("M3 - Spaced-Review Queue Priority", () => {
  it("should place misconception concepts before overdue-only concepts", () => {
    const engine = new LearningStateEngine();

    // Concept X: has misconception, medium mastery
    engine.recordEvent(makeEvent("x-seen", "concept-x", "seen"));
    engine.recordEvent(makeEvent("x-rec",  "concept-x", "recalled"));
    engine.recordEvent(
      makeEvent("x-misc", "concept-x", "misconception-detected", {
        description: "Wrong mental model",
      })
    );

    // Concept Y: no misconception, lower mastery (only seen)
    engine.recordEvent(makeEvent("y-seen", "concept-y", "seen"));

    const queue = engine.getReviewQueue(WS, USER);
    expect(queue.length).toBe(2);

    // Concept X (misconception) must appear before Y (no misconception)
    const xIdx = queue.findIndex((item) => item.state.conceptId === "concept-x");
    const yIdx = queue.findIndex((item) => item.state.conceptId === "concept-y");
    expect(xIdx).toBeLessThan(yIdx);
  });

  it("should expose hasMisconceptions and isOverdue flags on ReviewQueueItem", () => {
    const engine = new LearningStateEngine();

    engine.recordEvent(makeEvent("c-seen", "concept-c", "seen"));
    engine.recordEvent(
      makeEvent("c-misc", "concept-c", "misconception-detected", {
        description: "Off-by-one assumption",
      })
    );

    const queue = engine.getReviewQueue(WS, USER);
    const item = queue.find((i) => i.state.conceptId === "concept-c") as ReviewQueueItem;

    expect(item).toBeDefined();
    expect(item.hasMisconceptions).toBe(true);
    expect(typeof item.isOverdue).toBe("boolean");
  });

  it("should not include mastered concepts without misconceptions in the review queue", () => {
    const engine = new LearningStateEngine();

    // Drive concept to mastery >= 0.7 without misconceptions
    const events = [
      makeEvent("m-rec1",  "mastered", "recalled"),
      makeEvent("m-rec2",  "mastered", "recalled"),
      makeEvent("m-rec3",  "mastered", "recalled"),
      makeEvent("m-app1",  "mastered", "modified"),
      makeEvent("m-app2",  "mastered", "modified"),
      makeEvent("m-app3",  "mastered", "modified"),
      makeEvent("m-pred1", "mastered", "predicted"),
      makeEvent("m-pred2", "mastered", "predicted"),  // 0.50 prediction
      makeEvent("m-expl1", "mastered", "explained"),
      makeEvent("m-expl2", "mastered", "explained"),  // 0.40 explanation
    ];
    for (const e of events) engine.recordEvent(e);
    engine.recordConfidence(WS, USER, "mastered", 5);

    const mastery = engine.getMasteryScore(WS, USER, "mastered");
    expect(mastery).toBeGreaterThanOrEqual(0.7);

    // Should NOT be in queue unless overdue (nextReviewAt is in the future)
    const queue = engine.getReviewQueue(WS, USER);
    const masteredItem = queue.find((i) => i.state.conceptId === "mastered");
    expect(masteredItem).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 5: AnchorManager — auto-records seen + explained events
// ─────────────────────────────────────────────────────────────────────────────

describe("M3 - AnchorManager auto learning events", () => {
  it("should auto-record seen and explained events for each concept when an anchor is created", () => {
    const learningEngine = new LearningStateEngine();
    const anchorManager = new AnchorManager(undefined, learningEngine);

    anchorManager.createAnchor({
      id: "anchor-test-001",
      workspaceId: WS,
      blockId: sampleValidContract.blockId,
      source: {
        uri: "src/calculator.ts",
        start: { line: 0, character: 0 },
        end: { line: 10, character: 0 },
      },
      content: sampleValidContract,
    });

    // sampleValidContract has one concept: "invariants"
    const state = learningEngine.getState(WS, "default-user", "invariants");
    expect(state).toBeDefined();

    // 'seen' increments exposure
    expect(state?.exposure).toBe(1);

    // 'explained' increments explanation (0.2 per event)
    expect(state?.explanation).toBeCloseTo(0.2);

    // Events are in the event log
    const events = learningEngine.getEvents(WS);
    const seenEvt = events.find(
      (e) => e.kind === "seen" && e.conceptId === "invariants"
    );
    const explEvt = events.find(
      (e) => e.kind === "explained" && e.conceptId === "invariants"
    );
    expect(seenEvt).toBeDefined();
    expect(explEvt).toBeDefined();
  });

  it("should register concept taxonomy when an anchor is created", () => {
    const learningEngine = new LearningStateEngine();
    const anchorManager = new AnchorManager(undefined, learningEngine);

    anchorManager.createAnchor({
      id: "anchor-taxonomy-001",
      workspaceId: WS,
      blockId: sampleValidContract.blockId,
      source: {
        uri: "src/calculator.ts",
        start: { line: 0, character: 0 },
        end: { line: 10, character: 0 },
      },
      content: sampleValidContract,
    });

    // sampleValidContract concept: id="invariants", name="Class Invariants & Defensive Programming"
    //   prerequisiteIds: ["basic-functions", "error-handling"]
    const meta = learningEngine.getConceptMeta("invariants");
    expect(meta.name).toBe("Class Invariants & Defensive Programming");
    expect(meta.prerequisiteIds).toContain("basic-functions");
    expect(meta.prerequisiteIds).toContain("error-handling");
  });

  it("should not record events when no learningEngine is injected", () => {
    // AnchorManager without learningEngine — createAnchor must not throw
    const anchorManager = new AnchorManager();
    expect(() =>
      anchorManager.createAnchor({
        id: "anchor-no-engine",
        workspaceId: WS,
        blockId: sampleValidContract.blockId,
        source: {
          uri: "src/calculator.ts",
          start: { line: 0, character: 0 },
          end: { line: 10, character: 0 },
        },
        content: sampleValidContract,
      })
    ).not.toThrow();
  });

  it("should allow late-binding the LearningStateEngine via setLearningEngine", () => {
    const learningEngine = new LearningStateEngine();
    const anchorManager = new AnchorManager();

    // Bind after construction
    anchorManager.setLearningEngine(learningEngine);

    anchorManager.createAnchor({
      id: "anchor-late-bind",
      workspaceId: WS,
      blockId: sampleValidContract.blockId,
      source: {
        uri: "src/calculator.ts",
        start: { line: 0, character: 0 },
        end: { line: 10, character: 0 },
      },
      content: sampleValidContract,
    });

    const state = learningEngine.getState(WS, "default-user", "invariants");
    expect(state).toBeDefined();
    expect(state?.exposure).toBe(1);
  });
});
