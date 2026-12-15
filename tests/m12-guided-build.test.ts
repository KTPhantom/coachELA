import { describe, it, expect } from "vitest";
import {
  GuidedRevealEngine,
  GoalAgent,
  StagingVault,
  interfaceOf,
  type GuidedHooks,
  type GuidedLearningEvent,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
} from "../packages/agent-runtime/src/index.js";
import type { GuidedSessionView } from "../packages/contracts/src/index.js";
import { runProbes } from "../apps/vscode-extension/src/key-checker.js";
import { parseChatInput, renderSession } from "../apps/vscode-extension/src/chat-format.js";

// ── Fixtures: plain JavaScript, so the real probe runner needs no TypeScript support ──

const GUARD = '  if (b === 0) throw new Error("Division by zero");';
const FINITE = "  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;";
const HIDDEN = ["Division by zero", "Number.isFinite"];

const calc = (opts: { divide?: string[]; multiply?: string[] } = {}) => [
  "export function divide(a, b) {",
  ...(opts.divide ?? ["  return a / b;"]),
  "}",
  "",
  "export function multiply(a, b) {",
  ...(opts.multiply ?? ["  return a * b;"]),
  "}",
  "",
].join("\n");

const ORIGINAL = calc();
const STAGED = calc({ divide: [GUARD, "  return a / b;"], multiply: [FINITE, "  return a * b;"] });
const TEST_STAGED = 'import { divide } from "../src/calc.js";\n\nit("throws on zero", () => expect(() => divide(1, 0)).toThrow());\n';

/** The learner's own, different but correct, guards. */
const MY_DIVIDE = ['  if (!b) throw new Error("no zero allowed");', "  return a / b;"];
const MY_MULTIPLY = ["  if (!isFinite(a) || !isFinite(b)) return NaN;", "  return a * b;"];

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

const choiceQuestion = {
  type: "predict-choice",
  prompt: "After this change, what should happen for the edge case in the goal?",
  choices: ["It returns a number anyway", "It fails loudly", "It returns zero"],
  answerIndex: 1,
  answerKey: "",
  items: [] as string[],
  check: "",
  explanation: "Failing loudly makes the invalid input visible to the caller.",
  hint: "Think about how the caller would notice that something went wrong.",
};

const GOAL = {
  goal: "When an input is invalid, the function should not quietly return a misleading number.",
  conceptName: "guard clause",
  conceptIdea: "Check for bad input first, so the rest of the function can trust its inputs.",
};

type Handler = (req: LLMRequest) => unknown;

class FakeProvider implements LLMProviderGateway {
  public readonly name = "fake";
  public readonly isLive = true;
  public readonly requests: LLMRequest[] = [];
  public handlers: Record<string, Handler> = {
    "solution step": () => ({
      files: [{ path: "src/calc.js", newContent: STAGED }, { path: "tests/calc.test.js", newContent: TEST_STAGED }],
      assumptions: [],
    }),
    "explanation step": () => explanation,
    "You write one question": () => choiceQuestion,
    "decomposition step": () => {
      throw new Error("no grouping");
    },
    "You write the goal for one step": () => GOAL,
    "You write probes for one step": (req) =>
      req.prompt.includes("Division by zero") ? { expressions: ["divide(6, 3)", "divide(1, 0)"] }
        : req.prompt.includes("Number.isFinite") ? { expressions: ["multiply(2, 3)", "multiply(Infinity, 2)"] }
          : { expressions: [] },
  };

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    this.requests.push(req);
    const system = req.system ?? "";
    const marker = Object.keys(this.handlers).find((m) => system.includes(m));
    if (!marker) throw new Error(`Unexpected request: ${system.slice(0, 60)}`);
    return { text: JSON.stringify(this.handlers[marker](req)), model: "fake", tokensUsed: { prompt: 5, completion: 5, total: 10 } };
  }
}

function fakeHost(extra: Partial<GuidedHooks> = {}) {
  const disk = new Map<string, string>([["src/calc.js", ORIGINAL]]);
  const events: GuidedLearningEvent[] = [];
  const hooks: GuidedHooks = {
    readFile: async (path) => disk.get(path),
    applyPiece: async (req) => {
      disk.set(req.file, req.newContent);
      return { applied: true, changeId: `change-${req.pieceId}`, summary: req.title };
    },
    readWorkspace: async () => ({ workspaceId: "ws-m12", files: new Map(disk) }),
    runProbes: (request) => runProbes(request),
    onLearningEvent: (event) => events.push(event),
    ...extra,
  };
  return { disk, events, hooks };
}

async function prepare(provider: LLMProviderGateway, host: ReturnType<typeof fakeHost>) {
  const engine = new GuidedRevealEngine(provider, host.hooks, new StagingVault());
  const result = await engine.prepare({
    rawPrompt: "Make the calc functions reject invalid input",
    workspaceContext: { workspaceId: "ws-m12", files: new Map(host.disk) },
    mode: "build",
    budget: { maxTokens: 1_000_000, maxCalls: 100, timeoutMs: 60_000 },
  });
  if (!result.ok) throw new Error(result.reason);
  return { engine, view: result.view };
}

/** Prepared, checks allowed, started, and the first step's priming question skipped. */
async function writingFirstStep(host = fakeHost()) {
  const { engine, view } = await prepare(new FakeProvider(), host);
  let v = await engine.act(view.sessionId, { type: "allow-probes" });
  v = await engine.act(v.sessionId, { type: "start" });
  v = await engine.act(v.sessionId, { type: "skip", pieceId: v.build!.pieceId });
  return { engine, host, view: v };
}

const leaks = (view: GuidedSessionView) => HIDDEN.filter((text) => JSON.stringify(view).includes(text));
const act = (engine: GuidedRevealEngine, view: GuidedSessionView, type: "check" | "stuck" | "insert" | "next" | "mark-built" | "skip") =>
  engine.act(view.sessionId, { type, pieceId: view.build!.pieceId });

// ── The core promise ──────────────────────────────────────────────────────────

describe("M12 - Build mode: the learner writes the code", () => {
  it("passes a different-but-correct version and never shows CoachELA's code before it is built", async () => {
    const host = fakeHost();
    const { engine, view: prepared } = await prepare(new FakeProvider(), host);
    expect(prepared.mode).toBe("build");
    expect(prepared.probes).toEqual({ status: "needs-approval", steps: 2 });
    expect(leaks(prepared)).toEqual([]);

    let v = await engine.act(prepared.sessionId, { type: "allow-probes" });
    expect(v.probes).toEqual({ status: "ready", steps: 2 });
    v = await engine.act(v.sessionId, { type: "start" });
    expect(v.current).toBeUndefined();
    expect(v.build).toMatchObject({ phase: "priming", goal: GOAL.goal, help: "H0", line: 1, interface: [] });
    expect(v.build!.question!.choices).toHaveLength(3);

    // Priming: a wrong answer gets a hint and one retry; it never unlocks code.
    const id = v.build!.pieceId;
    v = await engine.act(v.sessionId, { type: "answer", pieceId: id, answer: { kind: "choice", index: 0 } });
    expect(v.build).toMatchObject({ phase: "priming", hint: choiceQuestion.hint });
    v = await engine.act(v.sessionId, { type: "answer", pieceId: id, answer: { kind: "choice", index: 1 } });
    expect(v.build!.phase).toBe("writing");
    expect(leaks(v)).toEqual([]);

    v = await act(engine, v, "check");
    expect(v.build!.check).toMatchObject({ verdict: "not-yet", message: expect.stringContaining("Nothing in src/calc.js has changed") });

    // A guard after the return: the probe reports what *their* code does.
    host.disk.set("src/calc.js", calc({ divide: ["  return a / b;", '  if (b === 0) throw new Error("x");'] }));
    v = await act(engine, v, "check");
    expect(v.build!.check).toMatchObject({
      verdict: "not-yet",
      failing: { expression: "divide(1, 0)", expected: "throws Error", actual: "Infinity" },
      passed: 1,
      total: 2,
    });
    expect(v.build!.check!.message).toContain("Which line decides that result?");
    expect(leaks(v)).toEqual([]);

    // Their own condition and message: same behavior, so it is built.
    host.disk.set("src/calc.js", calc({ divide: MY_DIVIDE }));
    v = await act(engine, v, "check");
    expect(v.build).toMatchObject({ phase: "done", outcome: "built", check: { verdict: "built", passed: 2, total: 2 } });
    expect(v.build!.check!.message).toContain("You built it yourself. That's a guard clause");
    // Now that they built it, CoachELA's version is shown for comparison.
    expect(v.build!.reveal!.diff).toContain("Division by zero");
    expect(host.events.some((e) => e.kind === "modified" && e.pieceId === id && e.grade === "correct")).toBe(true);
    expect(host.disk.get("src/calc.js")).toBe(calc({ divide: MY_DIVIDE }));

    const chat = renderSession(v);
    expect(chat.buttons.map((b) => b.text)).toEqual(["next"]);
    expect(parseChatInput(v, "next")).toEqual({ type: "next", pieceId: id });
  }, 30_000);

  it("reports a regression in an earlier step as such, then completes with the verify command", async () => {
    const verifyRuns: string[] = [];
    const host = fakeHost({ verifier: { command: "npm test", run: async () => (verifyRuns.push("run"), { passed: true, output: "ok" }) } });
    let { engine, view: v } = await writingFirstStep(host);
    host.disk.set("src/calc.js", calc({ divide: MY_DIVIDE }));
    v = await act(engine, v, "check");
    v = await act(engine, v, "next");

    v = await act(engine, v, "skip");
    expect(v.build!.phase).toBe("writing");
    // Step 2 passes its own probes, but the learner dropped their divide guard.
    host.disk.set("src/calc.js", calc({ multiply: MY_MULTIPLY }));
    v = await act(engine, v, "check");
    expect(v.build!.check).toMatchObject({
      verdict: "not-yet",
      failing: { expression: "divide(1, 0)", expected: "throws Error", actual: "Infinity" },
    });
    expect(v.build!.check!.message).toContain("step 1");
    host.disk.set("src/calc.js", calc({ divide: MY_DIVIDE, multiply: MY_MULTIPLY }));
    v = await act(engine, v, "check");
    expect(v.build!.outcome).toBe("built");
    v = await act(engine, v, "next");

    // The test step has no probes: Check asks to run the verify command on the learner's files.
    v = await act(engine, v, "skip");
    host.disk.set("tests/calc.test.js", 'import { divide } from "../src/calc.js";\n\nit("rejects zero", () => expect(() => divide(2, 0)).toThrow());\n');
    v = await act(engine, v, "check");
    expect(v.verification).toEqual({ pieceId: v.pieces[2].id, kind: "build", command: "npm test", status: "awaiting-approval" });
    expect(verifyRuns).toEqual([]);
    v = await engine.act(v.sessionId, { type: "verify" });
    expect(verifyRuns).toEqual(["run"]);
    expect(v.build).toMatchObject({ phase: "done", outcome: "built" });
    // Already verified, so Next does not ask to run the checkpoint again.
    v = await act(engine, v, "next");
    expect(v.status).toBe("complete");
    expect(verifyRuns).toEqual(["run"]);
    expect(v.summary).toMatchObject({ built: 3, builtWithHelp: 0, shown: 0 });
    expect(v.summary!.linesWritten).toBe(v.summary!.linesTotal);
    expect(v.pieces.map((p) => p.outcome)).toEqual(["built", "built", "built"]);
  }, 30_000);
});

describe("M12 - Build mode help ladder", () => {
  it("climbs one rung per request, each showing only its own help, and Insert counts as shown", async () => {
    let { engine, host, view: v } = await writingFirstStep();
    const id = v.build!.pieceId;

    v = await act(engine, v, "stuck");
    expect(v.build).toMatchObject({ help: "H1", hint: choiceQuestion.hint });
    expect(v.build!.concept).toBeUndefined();
    v = await act(engine, v, "stuck");
    expect(v.build).toMatchObject({ help: "H2", concept: { name: GOAL.conceptName, idea: GOAL.conceptIdea } });
    v = await act(engine, v, "stuck");
    expect(v.build!.help).toBe("H3");
    expect(v.build!.skeleton).toContain("export function divide");
    v = await act(engine, v, "stuck");
    expect(v.build!.help).toBe("H4");
    expect(v.build!.skeleton).toBeUndefined();
    expect(v.build!.fillIn!.lines.join("\n")).toContain("____");
    expect(leaks(v)).toEqual([]);
    expect(parseChatInput(v, "insert")).toBeUndefined();

    v = await act(engine, v, "stuck");
    expect(v.build!.help).toBe("H5");
    expect(v.build!.reveal!.diff).toContain("Division by zero");
    expect(parseChatInput(v, "insert")).toEqual({ type: "insert", pieceId: id });
    v = await act(engine, v, "insert");
    expect(v.build).toMatchObject({ phase: "done", outcome: "shown" });
    expect(host.disk.get("src/calc.js")).toBe(calc({ divide: [GUARD, "  return a / b;"] }));
    expect(host.events.filter((e) => e.pieceId === id).map((e) => e.kind)).toContain("seen");
    expect(host.events.some((e) => e.pieceId === id && e.kind === "modified")).toBe(false);
  }, 30_000);

  it("a step built after the skeleton counts as built with help; typing it after Show me counts as shown", async () => {
    let { engine, host, view: v } = await writingFirstStep();
    for (let i = 0; i < 3; i++) v = await act(engine, v, "stuck");
    expect(v.build!.help).toBe("H3");
    host.disk.set("src/calc.js", calc({ divide: MY_DIVIDE }));
    v = await act(engine, v, "check");
    expect(v.build!.outcome).toBe("built-with-help");

    const second = await writingFirstStep();
    let w = await second.engine.act(second.view.sessionId, { type: "reveal", pieceId: second.view.build!.pieceId });
    second.host.disk.set("src/calc.js", calc({ divide: [GUARD, "  return a / b;"] }));
    w = await act(second.engine, w, "check");
    expect(w.build!.outcome).toBe("shown");
  }, 30_000);
});

describe("M12 - checks without probes", () => {
  it("declining code checks falls back to Mark as built when no verify command is set", async () => {
    const host = fakeHost();
    const { engine, view } = await prepare(new FakeProvider(), host);
    let v = await engine.act(view.sessionId, { type: "decline-probes" });
    expect(v.probes!.status).toBe("declined");
    v = await engine.act(v.sessionId, { type: "start" });
    v = await act(engine, v, "skip");
    host.disk.set("src/calc.js", calc({ divide: MY_DIVIDE }));
    v = await act(engine, v, "check");
    expect(v.build!.check).toMatchObject({ verdict: "not-yet", canMarkBuilt: true });
    expect(parseChatInput(v, "mark built")).toEqual({ type: "mark-built", pieceId: v.build!.pieceId });
    v = await act(engine, v, "mark-built");
    expect(v.build).toMatchObject({ outcome: "built", check: { message: expect.stringContaining("could not check") } });
  });

  it("drops probes that give different results on two runs of the hidden solution", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write probes for one step"] = (req) =>
      req.prompt.includes("Division by zero") ? { expressions: ["divide(6, 3)", "Math.random()"] } : { expressions: [] };
    const host = fakeHost();
    const { engine, view } = await prepare(provider, host);
    expect(view.probes).toEqual({ status: "needs-approval", steps: 1 });
    let v = await engine.act(view.sessionId, { type: "allow-probes" });
    expect(v.probes).toEqual({ status: "ready", steps: 1 });
    v = await engine.act(v.sessionId, { type: "start" });
    v = await act(engine, v, "skip");
    host.disk.set("src/calc.js", calc({ divide: MY_DIVIDE }));
    v = await act(engine, v, "check");
    // Only the deterministic probe remained, and it passes.
    expect(v.build!.check).toMatchObject({ verdict: "built", passed: 1, total: 1 });
  }, 30_000);
});

describe("M12 - goals and interfaces", () => {
  it("gives the learner only the names other code relies on", () => {
    const diff = [
      "+export function modulo(a: number, b: number): number {",
      "+  return ((a % b) + b) % b;",
      "+}",
      "+const helper = (x: number): number => x * 2;",
      "+def area(r):",
    ].join("\n");
    expect(interfaceOf(diff, "expect(modulo(-7, 3)).toBe(2); area(2)")).toEqual([
      "export function modulo(a: number, b: number): number",
      "def area(r)",
    ]);
    expect(interfaceOf(diff, "nothing uses them")).toEqual([]);
  });

  it("rejects a goal that quotes the hidden code", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write the goal for one step"] = () => ({ ...GOAL, goal: `Add ${GUARD.trim()} at the top of divide.` });
    const agent = new GoalAgent(provider);
    const diff = `+${GUARD}`;
    await expect(agent.run(
      { pieceId: "p", title: "t", file: "src/calc.js", diff, whyStack: explanation.whyStack, concepts: [] },
      { workspaceId: "w", taskId: "t" }
    )).rejects.toThrow("quotes the hidden code");

    // In a session the engine falls back to the step title.
    const host = fakeHost();
    const { engine, view } = await prepare(provider, host);
    const v = await engine.act(view.sessionId, { type: "start" });
    expect(v.build!.goal).toBe(v.build!.title);
    expect(leaks(v)).toEqual([]);
  });
});
