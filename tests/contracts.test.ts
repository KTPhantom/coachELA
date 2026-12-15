import { describe, it, expect } from "vitest";
import { ContractValidator } from "../packages/explainability/src/validator.js";
import { sampleValidContract } from "../packages/test-fixtures/src/index.js";
import { calculateMastery } from "../packages/contracts/src/learning.js";
import { AnchorManager } from "../packages/knowledge-engine/src/anchor-manager.js";
import { LearningStateEngine } from "../packages/knowledge-engine/src/learning-engine.js";

describe("ExplainabilityContract & Validator", () => {
  const validator = new ContractValidator();

  it("should accept sampleValidContract from test-fixtures", () => {
    const report = validator.validate(sampleValidContract);
    expect(report.isValid).toBe(true);
    expect(report.errors).toHaveLength(0);
  });

  it("should reject contract with missing WhyStack fields", () => {
    const invalid = {
      ...sampleValidContract,
      whyStack: {
        what: "Valid description of what it does",
        why: "Short", // < 10 chars
        whyHere: "",
        whyNot: "",
        whatBreaks: "",
      },
    };
    const report = validator.validate(invalid);
    expect(report.isValid).toBe(false);
    expect(report.errors.length).toBeGreaterThan(0);
  });

  it("should reject vague phrases in whyStack", () => {
    const vagueContract = {
      ...sampleValidContract,
      whyStack: {
        ...sampleValidContract.whyStack,
        why: "fixed code and makes it work",
      },
    };
    const report = validator.validate(vagueContract);
    expect(report.isValid).toBe(false);
    expect(report.errors.some((e) => e.includes("vague text"))).toBe(true);
  });
});

describe("Mastery Heuristic & Learning Engine", () => {
  it("should correctly compute weighted mastery score", () => {
    const score = calculateMastery({
      recall: 0.8,      // 0.25 * 0.8 = 0.2
      application: 0.8, // 0.25 * 0.8 = 0.2
      prediction: 0.5,  // 0.20 * 0.5 = 0.1
      explanation: 0.6, // 0.15 * 0.6 = 0.09
      confidence: 1.0,  // 0.15 * 1.0 = 0.15
      // Total = 0.2 + 0.2 + 0.1 + 0.09 + 0.15 = 0.74
    });
    expect(score).toBeCloseTo(0.74, 2);
  });

  it("should update learning state on learning events", () => {
    const engine = new LearningStateEngine();
    engine.recordEvent({
      id: "ev-1",
      workspaceId: "ws-1",
      userId: "u-1",
      conceptId: "recursion",
      kind: "seen",
      payload: {},
      timestamp: new Date().toISOString(),
    });

    const state = engine.getState("ws-1", "u-1", "recursion");
    expect(state).toBeDefined();
    expect(state?.exposure).toBe(1);

    engine.recordEvent({
      id: "ev-2",
      workspaceId: "ws-1",
      userId: "u-1",
      conceptId: "recursion",
      kind: "predicted",
      payload: {},
      timestamp: new Date().toISOString(),
    });
    expect(engine.getState("ws-1", "u-1", "recursion")?.prediction).toBe(0.25);
  });
});

describe("AnchorManager", () => {
  it("should store and retrieve knowledge anchors", () => {
    const manager = new AnchorManager();
    const anchor = manager.createAnchor({
      id: "anc-1",
      workspaceId: "ws-1",
      blockId: "block-1",
      source: {
        uri: "file:///src/calculator.ts",
        start: { line: 10, character: 0 },
        end: { line: 15, character: 20 },
      },
      content: sampleValidContract,
    });

    expect(anchor.id).toBe("anc-1");
    expect(manager.getAnchor("anc-1")).toEqual(anchor);
    expect(manager.findByFile("file:///src/calculator.ts")).toHaveLength(1);
  });
});
