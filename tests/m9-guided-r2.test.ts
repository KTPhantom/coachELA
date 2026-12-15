import { describe, it, expect } from "vitest";
import {
  GuidedRevealEngine,
  StagingVault,
  allowedQuestionTypes,
  answersMatch,
  applyGrouping,
  balancedNeedsQuestion,
  buildFillIn,
  buildSkeleton,
  decompose,
  gradeFillIn,
  gradeOrder,
  gradeValue,
  initialLevel,
  nextLevel,
  shuffleOrder,
  type ConceptEvidence,
  type GradeDispute,
  type GuidedHooks,
  type GuidedLearningEvent,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
  type OrderQuestion,
  type RevealEvent,
  type ValueQuestion,
} from "../packages/agent-runtime/src/index.js";
import type { GuidedSessionView, RevealLevel } from "../packages/contracts/src/index.js";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const CALC_ORIGINAL = [
  "export function divide(a: number, b: number): number {",
  "  return a / b;",
  "}",
  "",
  "export function multiply(a: number, b: number): number {",
  "  return a * b;",
  "}",
  "",
].join("\n");

const GUARD = '  if (b === 0) throw new Error("Division by zero");';
const FINITE = "  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;";

const CALC_STAGED = [
  "export function divide(a: number, b: number): number {",
  GUARD,
  "  return a / b;",
  "}",
  "",
  "export function multiply(a: number, b: number): number {",
  FINITE,
  "  return a * b;",
  "}",
  "",
].join("\n");

const TEST_STAGED = [
  'import { divide } from "../src/calc";',
  "",
  'it("throws on zero", () => expect(() => divide(1, 0)).toThrow());',
  "",
].join("\n");

const SOLUTION = [
  { path: "src/calc.ts", newContent: CALC_STAGED },
  { path: "tests/calc.test.ts", newContent: TEST_STAGED },
];

const explanation = {
  whyStack: {
    what: "Adds a guard so invalid input is rejected before the arithmetic runs.",
    why: "The user asked for invalid input to fail loudly instead of producing a silent wrong value.",
    whyHere: "The guard sits at the top of the function so every caller is covered.",
    whyNot: "Validating in each caller was rejected because a single caller could forget it.",
    whatBreaks: "Callers that relied on the old silent behavior will now see a different result.",
  },
  concepts: [{ id: "input-validation", name: "Input validation", prerequisiteIds: [] }],
  risks: [{ severity: "low", description: "Existing callers may not expect the new behavior", mitigation: "Search for callers" }],
  verification: [{ kind: "test", instruction: "Run the calculator tests" }],
  uncertainty: [],
};

const EMPTY = { choices: [] as string[], answerIndex: 0, answerKey: "", items: [] as string[] };
const choiceQuestion = {
  ...EMPTY,
  type: "predict-choice",
  prompt: "After this change, what should happen when the second argument is zero?",
  choices: ["It returns Infinity", "It throws an error", "It returns zero"],
  answerIndex: 1,
  explanation: "Throwing makes the invalid input visible to the caller.",
  hint: "Think about how the caller would notice that something went wrong.",
};

type Handler = (req: LLMRequest) => unknown;

/** Live fake provider that answers each agent by a marker in its system prompt. */
class FakeProvider implements LLMProviderGateway {
  public readonly name = "fake";
  public readonly isLive = true;
  public readonly requests: LLMRequest[] = [];
  public handlers: Record<string, Handler> = {
    "solution step": () => ({ files: SOLUTION, assumptions: ["Inputs are numbers"] }),
    "explanation step": () => explanation,
    "You write one question": () => choiceQuestion,
    "decomposition step": () => {
      throw new Error("no grouping");
    },
    "You grade one learner answer": () => ({ grade: "partial", reason: "Close, but not quite the key idea." }),
  };

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    this.requests.push(req);
    const system = req.system ?? "";
    const marker = Object.keys(this.handlers).find((m) => system.includes(m));
    if (!marker) throw new Error(`Unexpected request: ${system.slice(0, 60)}`);
    return { text: JSON.stringify(this.handlers[marker](req)), model: "fake", tokensUsed: { prompt: 5, completion: 5, total: 10 } };
  }

  public count(marker: string): number {
    return this.requests.filter((r) => (r.system ?? "").includes(marker)).length;
  }
}

function fakeHost(files: Record<string, string>, extra: Partial<GuidedHooks> = {}) {
  const disk = new Map(Object.entries(files));
  const events: GuidedLearningEvent[] = [];
  const disputes: GradeDispute[] = [];
  const hooks: GuidedHooks = {
    readFile: async (path) => disk.get(path),
    applyPiece: async (req) => {
      disk.set(req.file, req.newContent);
      return { applied: true, changeId: `change-${req.pieceId}`, summary: req.title };
    },
    onLearningEvent: (event) => events.push(event),
    onDispute: (dispute) => disputes.push(dispute),
    ...extra,
  };
  return { disk, events, disputes, hooks };
}

async function prepare(
  provider: LLMProviderGateway,
  host: ReturnType<typeof fakeHost>,
  mode: "teach" | "balanced" | "fast",
  vault = new StagingVault()
) {
  const engine = new GuidedRevealEngine(provider, host.hooks, vault);
  const result = await engine.prepare({
    rawPrompt: "Make the calc functions reject invalid input",
    workspaceContext: { workspaceId: "ws-m9", files: new Map(host.disk) },
    mode,
    budget: { maxTokens: 1_000_000, maxCalls: 100, timeoutMs: 60_000 },
  });
  if (!result.ok) throw new Error(result.reason);
  return { engine, view: result.view, vault };
}

async function revealAndApply(engine: GuidedRevealEngine, view: GuidedSessionView): Promise<GuidedSessionView> {
  const pieceId = view.current!.pieceId;
  if (view.current!.level !== "L4") view = await engine.act(view.sessionId, { type: "reveal", pieceId });
  return engine.act(view.sessionId, { type: "apply", pieceId });
}

const wrong = { kind: "choice", index: 0 } as const;

// ── Scaffolds ─────────────────────────────────────────────────────────────────

describe("M9 - scaffolds", () => {
  const diff = [
    "@@ -0,0 +1,7 @@",
    "+export function modulo(a: number, b: number): number {",
    '+  if (b === 0) throw new Error("Modulo by zero");',
    "+  const r = a % b;",
    "+  return r < 0 ? r + Math.abs(b) : r;",
    "+}",
  ].join("\n");

  it("skeleton keeps the signature and hides the body", () => {
    const skeleton = buildSkeleton(diff, "src/calc.ts");
    expect(skeleton).toContain("export function modulo(a: number, b: number): number {");
    expect(skeleton).toContain("/* … */");
    expect(skeleton).not.toContain("Modulo by zero");
    expect(skeleton).not.toContain("Math.abs");
    expect(buildSkeleton("+def f(x):\n+    return x * 2", "app.py")).toBe("def f(x):\n    ...");
  });

  it("fill-in blanks the lines with the most logic, never the signature or braces", () => {
    const fillIn = buildFillIn(diff)!;
    expect(fillIn.answers).toHaveLength(2);
    expect(fillIn.answers).toContain('if (b === 0) throw new Error("Modulo by zero");');
    expect(fillIn.answers).toContain("return r < 0 ? r + Math.abs(b) : r;");
    expect(fillIn.lines[0]).toContain("export function modulo");
    expect(fillIn.lines.filter((l) => l.trim() === "____")).toHaveLength(2);
    expect(buildFillIn("+}\n+import x from \"y\";")).toBeUndefined();
  });
});

// ── Graders ───────────────────────────────────────────────────────────────────

describe("M9 - deterministic graders", () => {
  it("normalizes typed answers before comparing", () => {
    expect(answersMatch("infinity", "Infinity")).toBe(true);
    expect(answersMatch("1.0", "1")).toBe(true);
    expect(answersMatch(' "abc"; ', "abc")).toBe(true);
    expect(answersMatch("b !== 0", "b === 0")).toBe(false);
  });

  it("value: a near-miss is flagged for model judgment; the key is labelled unverified", () => {
    const q: ValueQuestion = {
      id: "q", type: "predict-value", prompt: "p", hint: "h", explanation: "e", conceptIds: [], keyVerified: false, answerKey: "Infinity",
    };
    expect(gradeValue(q, "infinty")).toMatchObject({ grade: "incorrect", nearMiss: true });
    expect(gradeValue(q, "NaN").nearMiss).toBe(false);
    expect(gradeValue(q, "NaN").reason).toContain("expected answer (not executed)");
  });

  it("order: maps the shown order back to the true sequence", () => {
    const q: OrderQuestion = {
      id: "q", type: "order", prompt: "p", hint: "h", explanation: "e", conceptIds: [], keyVerified: false,
      items: ["check", "compute", "return"], shown: [2, 0, 1],
    };
    // Shown: return, check, compute → correct order is shown indices 1, 2, 0.
    expect(gradeOrder(q, [1, 2, 0]).grade).toBe("correct");
    expect(gradeOrder(q, [1, 0, 2]).grade).toBe("incorrect");
    expect(gradeOrder(q, [0, 0, 1]).grade).toBe("incorrect");
  });

  it("fill-in: partial when some blanks match, near-miss when all are close", () => {
    expect(gradeFillIn(["return a / b;"], ["return a/b"]).grade).toBe("incorrect");
    expect(gradeFillIn(["return a / b;"], ["return a / b"]).grade).toBe("correct");
    const result = gradeFillIn(["if (b === 0) throw x;", "return r;"], ["if (b === 0) throw x;", "return  q;"]);
    expect(result.grade).toBe("partial");
    expect(result.nearMiss).toBe(true);
  });
});

// ── Reveal policy, question quota, grouping ───────────────────────────────────

describe("M9 - reveal policy", () => {
  it("any four answers from L0 reach L4", () => {
    const events: RevealEvent[] = ["answer-correct", "answer-partial", "answer-incorrect"];
    const walk = (level: RevealLevel, depth: number): boolean =>
      level === "L4" || (depth > 0 && events.every((e) => walk(nextLevel(level, e, "explain"), depth - 1) && walk(nextLevel(level, e), depth - 1)));
    expect(walk("L0", 4)).toBe(true);
    expect(nextLevel("L0", "answer-partial", "explain")).toBe("L2");
    expect(nextLevel("L0", "answer-partial", "predict-value")).toBe("L1");
  });

  it("Balanced asks when a concept is weak, misunderstood, or new", () => {
    const strong: ConceptEvidence = { mastery: 0.9, misconceptions: 0 };
    expect(balancedNeedsQuestion([strong])).toBe(false);
    expect(balancedNeedsQuestion([strong, { mastery: 0.4, misconceptions: 0 }])).toBe(true);
    expect(balancedNeedsQuestion([{ mastery: 0.9, misconceptions: 1 }])).toBe(true);
    expect(balancedNeedsQuestion([{ misconceptions: 0 }])).toBe(true);
    expect(initialLevel("balanced", true, false)).toBe("L4");
    expect(initialLevel("balanced", true, true)).toBe("L0");
  });

  it("allows Explain on at most one in three questions, Locate only with several files", () => {
    const types = Array.from({ length: 9 }, (_, i) => allowedQuestionTypes(i, 2));
    expect(types.filter((t) => t.includes("explain"))).toHaveLength(3);
    expect(allowedQuestionTypes(0, 1)).not.toContain("locate");
    expect(allowedQuestionTypes(0, 2)).toContain("locate");
  });

  it("shuffles order questions deterministically and never shows the true order", () => {
    for (const n of [2, 3, 4, 5, 6]) {
      const order = shuffleOrder(n, `piece-${n}`);
      expect([...order].sort()).toEqual(Array.from({ length: n }, (_, i) => i));
      expect(order.every((v, i) => v === i)).toBe(false);
      expect(shuffleOrder(n, `piece-${n}`)).toEqual(order);
    }
  });
});

describe("M9 - model grouping validation", () => {
  const files = [
    { path: "src/calc.ts", originalContent: CALC_ORIGINAL, stagedContent: CALC_STAGED },
    { path: "tests/calc.test.ts", originalContent: "", stagedContent: TEST_STAGED },
  ];
  const mechanical = decompose(files);
  const noLeak = () => false;

  it("accepts a pure regrouping and keeps the last piece a checkpoint", () => {
    const result = applyGrouping(files, mechanical, {
      pieces: [
        { title: "Guard both functions", hunkIds: ["src/calc.ts#h0", "src/calc.ts#h1"], checkpoint: true },
        { title: "Test the guard", hunkIds: ["tests/calc.test.ts#h0"], checkpoint: false },
      ],
    }, noLeak);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pieces.map((p) => p.title)).toEqual(["Guard both functions", "Test the guard"]);
      expect(result.pieces.map((p) => p.checkpoint)).toEqual([true, true]);
    }
  });

  it("rejects missing, duplicate, unknown, cross-file, misordered, and leaky groupings", () => {
    const reject = (pieces: Array<{ title: string; hunkIds: string[] }>, leaks = noLeak) => {
      const result = applyGrouping(files, mechanical, { pieces: pieces.map((p) => ({ ...p, checkpoint: false })) }, leaks);
      return result.ok ? [] : result.errors;
    };
    const all = ["src/calc.ts#h0", "src/calc.ts#h1", "tests/calc.test.ts#h0"];
    expect(reject([{ title: "a", hunkIds: all.slice(0, 2) }]).join()).toContain("Missing hunks");
    expect(reject([{ title: "a", hunkIds: [...all, all[0]] }]).join()).toContain("more than one piece");
    expect(reject([{ title: "a", hunkIds: [...all, "x#h9"] }]).join()).toContain("unknown hunk");
    expect(reject([{ title: "a", hunkIds: all }]).join()).toContain("spans several files");
    expect(reject([
      { title: "t", hunkIds: [all[2]] }, { title: "c", hunkIds: all.slice(0, 2) },
    ]).join()).toContain("imports");
    expect(reject([
      { title: "c", hunkIds: all.slice(0, 2) }, { title: "t", hunkIds: [all[2]] },
    ], () => true).join()).toContain("quotes the code");
  });
});

// ── Engine ────────────────────────────────────────────────────────────────────

describe("M9 - GuidedRevealEngine R2", () => {
  it("never puts code a level hides into the view, L0 through L3", async () => {
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(new FakeProvider(), host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    const pieceId = view.current!.pieceId;
    const levels: string[] = [];
    for (let i = 0; i < 3; i++) {
      const json = JSON.stringify(view);
      levels.push(view.current!.level);
      expect(json).not.toContain("Division by zero");
      expect(json).not.toContain("Number.isFinite");
      expect(view.current!.reveal).toBeUndefined();
      view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: wrong });
    }
    expect(levels).toEqual(["L0", "L1", "L2"]);
    expect(view.current!.level).toBe("L3");
    expect(view.current!.question).toBeUndefined();
    expect(view.current!.fillIn!.blanks).toBe(1);
    expect(JSON.stringify(view)).not.toContain("Division by zero");
  });

  it("grades a completed fill-in as correct and records it as modified", async () => {
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(new FakeProvider(), host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    const pieceId = view.current!.pieceId;
    for (let i = 0; i < 3; i++) view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: wrong });
    view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: { kind: "blanks", values: [GUARD] } });
    expect(view.current!.level).toBe("L4");
    expect(view.current!.feedback!.grade).toBe("correct");
    expect(host.events.filter((e) => e.kind === "modified").map((e) => e.grade)).toEqual(["correct"]);
  });

  it("sends a near-miss value answer to the grader, which may only raise the grade", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write one question"] = () => ({
      ...EMPTY, type: "predict-value", prompt: "What does divide(5, 0) return today?",
      answerKey: "Infinity", explanation: "Dividing by zero gives Infinity in JavaScript.", hint: "It is not an error.",
    });
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(provider, host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    expect(view.current!.question!.type).toBe("predict-value");
    const pieceId = view.current!.pieceId;

    view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: { kind: "text", text: "infinty" } });
    expect(provider.count("You grade one learner answer")).toBe(1);
    expect(view.current!.feedback!.grade).toBe("partial");
    expect(view.current!.level).toBe("L1");

    view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: { kind: "text", text: "infinity" } });
    expect(provider.count("You grade one learner answer")).toBe(1);
    expect(view.current!.feedback).toMatchObject({ grade: "correct", keyVerified: false });
  });

  it("model-judges Explain answers, records misconceptions, and lets the learner dispute a miss", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write one question"] = (req) => req.prompt.includes("explain")
      ? { ...EMPTY, type: "explain", prompt: "Why should the test expect an error?", explanation: "The guard throws on zero.", hint: "What did the guard do?" }
      : choiceQuestion;
    provider.handlers["You grade one learner answer"] = () => ({
      grade: "incorrect", reason: "The guard throws; it does not return zero.", misconception: "dividing by zero returns 0",
    });
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(provider, host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    view = await revealAndApply(engine, view);
    view = await revealAndApply(engine, view);
    expect(view.current!.question!.type).toBe("explain");
    const pieceId = view.current!.pieceId;

    view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: { kind: "text", text: "Because it returns 0" } });
    expect(view.current!.feedback).toMatchObject({ grade: "incorrect", disputable: true });
    expect(view.current!.feedback!.message).toContain("does not return zero");
    expect(host.events.find((e) => e.kind === "misconception-detected")?.belief).toBe("dividing by zero returns 0");
    expect(host.events.filter((e) => e.kind === "explained").map((e) => e.grade)).toEqual(["incorrect"]);

    view = await engine.act(view.sessionId, { type: "dispute", pieceId });
    expect(view.current!.feedback!.grade).toBe("partial");
    expect(view.current!.feedback!.disputable).toBeUndefined();
    expect(host.disputes).toHaveLength(1);
    expect(host.disputes[0].answer).toBe("Because it returns 0");
  });

  it("asks before verifying a checkpoint, pauses on failure, and records tested on a pass", async () => {
    const runs: boolean[] = [false, true];
    let calls = 0;
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL }, {
      verifier: { command: "npm test", run: async () => ({ passed: runs[calls++], output: calls === 1 ? "1 failing" : "ok" }) },
    });
    const { engine, view: ready } = await prepare(new FakeProvider(), host, "fast");
    let view = await engine.act(ready.sessionId, { type: "start" });
    view = await revealAndApply(engine, view);
    view = await revealAndApply(engine, view);
    view = await revealAndApply(engine, view);

    expect(calls).toBe(0);
    expect(view.verification).toMatchObject({ command: "npm test", status: "awaiting-approval" });
    expect(view.current).toBeUndefined();

    view = await engine.act(view.sessionId, { type: "verify" });
    expect(view.status).toBe("needs-attention");
    expect(view.verification).toMatchObject({ status: "failed", output: "1 failing" });

    view = await engine.act(view.sessionId, { type: "verify" });
    expect(view.status).toBe("complete");
    expect(calls).toBe(2);
    expect(host.events.filter((e) => e.kind === "tested")).toHaveLength(3);
  });

  it("skip-verify continues without running anything", async () => {
    let calls = 0;
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL }, {
      verifier: { command: "npm test", run: async () => ({ passed: true, output: String(++calls) }) },
    });
    const { engine, view: ready } = await prepare(new FakeProvider(), host, "fast");
    let view = await engine.act(ready.sessionId, { type: "start" });
    while (!view.verification) view = await revealAndApply(engine, view);
    view = await engine.act(view.sessionId, { type: "skip-verify" });
    expect(view.status).toBe("complete");
    expect(calls).toBe(0);
  });

  it("Balanced mode skips questions on mastered concepts and asks on new ones", async () => {
    const strong = fakeHost({ "src/calc.ts": CALC_ORIGINAL }, { conceptEvidence: (ids) => ids.map(() => ({ mastery: 0.95, misconceptions: 0 })) });
    const p1 = new FakeProvider();
    const { engine, view: ready } = await prepare(p1, strong, "balanced");
    expect(p1.count("You write one question")).toBe(0);
    expect((await engine.act(ready.sessionId, { type: "start" })).current!.level).toBe("L4");

    const fresh = fakeHost({ "src/calc.ts": CALC_ORIGINAL }, { conceptEvidence: (ids) => ids.map(() => ({ misconceptions: 0 })) });
    const p2 = new FakeProvider();
    const second = await prepare(p2, fresh, "balanced");
    expect(p2.count("You write one question")).toBe(3);
    expect((await second.engine.act(second.view.sessionId, { type: "start" })).current!.level).toBe("L0");
  });

  it("uses a valid model grouping and falls back to mechanical pieces after two bad ones", async () => {
    const good = new FakeProvider();
    good.handlers["decomposition step"] = () => ({
      pieces: [
        { title: "Guard both calculator functions", hunkIds: ["src/calc.ts#h0", "src/calc.ts#h1"], checkpoint: true },
        { title: "Test the zero guard", hunkIds: ["tests/calc.test.ts#h0"], checkpoint: false },
      ],
    });
    const { view } = await prepare(good, fakeHost({ "src/calc.ts": CALC_ORIGINAL }), "fast");
    expect(view.pieces.map((p) => p.title)).toEqual(["Guard both calculator functions", "Test the zero guard"]);

    const bad = new FakeProvider();
    bad.handlers["decomposition step"] = () => ({ pieces: [{ title: "Only one", hunkIds: ["src/calc.ts#h0"], checkpoint: false }] });
    const fallback = await prepare(bad, fakeHost({ "src/calc.ts": CALC_ORIGINAL }), "fast");
    expect(bad.count("decomposition step")).toBe(2);
    expect(bad.requests.filter((r) => (r.system ?? "").includes("decomposition step"))[1].prompt).toContain("Missing hunks");
    expect(fallback.view.pieces).toHaveLength(3);
  });

  it("when the budget runs out mid-session, grading stops and later pieces are revealed directly", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write one question"] = (req) => req.prompt.includes("explain")
      ? { ...EMPTY, type: "explain", prompt: "Why should the test expect an error?", explanation: "The guard throws.", hint: "What did the guard do?" }
      : choiceQuestion;
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready, vault } = await prepare(provider, host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    view = await revealAndApply(engine, view);
    view = await revealAndApply(engine, view);
    const budget = vault.get(view.sessionId)!.budget;
    budget.usedCalls = budget.maxCalls;

    view = await engine.act(view.sessionId, { type: "answer", pieceId: view.current!.pieceId, answer: { kind: "text", text: "It throws" } });
    expect(provider.count("You grade one learner answer")).toBe(0);
    expect(view.current!.feedback!.grade).toBe("partial");
    expect(vault.get(view.sessionId)!.fastForward).toBe(true);
  });
});
