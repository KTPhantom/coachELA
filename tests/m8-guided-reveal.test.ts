import { describe, it, expect } from "vitest";
import {
  GuidedRevealEngine,
  MockLLMProvider,
  StagingVault,
  applyHunks,
  canHint,
  checkCoverage,
  computeHunks,
  decompose,
  initialLevel,
  leaksCode,
  nextLevel,
  normalizeEol,
  restoreEol,
  type GuidedHooks,
  type GuidedLearningEvent,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
  type PieceApplyRequest,
} from "../packages/agent-runtime/src/index.js";
import type { GuidedSessionView } from "../packages/contracts/src/index.js";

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

const CALC_STAGED = [
  "export function divide(a: number, b: number): number {",
  '  if (b === 0) throw new Error("Division by zero");',
  "  return a / b;",
  "}",
  "",
  "export function multiply(a: number, b: number): number {",
  "  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;",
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

const question = {
  type: "predict-choice",
  answerKey: "",
  items: [] as string[],
  prompt: "After this change, what should happen when the second argument is zero?",
  choices: ["It returns Infinity", "It throws an error", "It returns zero"],
  answerIndex: 1,
  explanation: "Throwing makes the invalid input visible to the caller.",
  hint: "Think about how the caller would notice that something went wrong.",
};

/** Live provider that answers each agent by its system prompt and counts calls. */
class RoutingProvider implements LLMProviderGateway {
  public readonly name = "routing";
  public readonly isLive = true;
  public readonly requests: LLMRequest[] = [];

  constructor(private readonly solutionFiles: Array<{ path: string; newContent: string }>) {}

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    this.requests.push(req);
    const system = req.system ?? "";
    let body: unknown;
    if (system.includes("solution step")) body = { files: this.solutionFiles, assumptions: ["Inputs are numbers"] };
    else if (system.includes("explanation step")) body = explanation;
    else if (system.includes("You write one question")) body = question;
    else throw new Error(`Unexpected request: ${system.slice(0, 60)}`);
    return { text: JSON.stringify(body), model: "routing-model", tokensUsed: { prompt: 10, completion: 10, total: 20 } };
  }

  public count(marker: string): number {
    return this.requests.filter((r) => (r.system ?? "").includes(marker)).length;
  }
}

/** In-memory workspace standing in for the VS Code host. */
function fakeHost(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const applied: PieceApplyRequest[] = [];
  const events: GuidedLearningEvent[] = [];
  const hooks: GuidedHooks = {
    readFile: async (path) => disk.get(path),
    applyPiece: async (req) => {
      disk.set(req.file, req.newContent);
      applied.push(req);
      return { applied: true, changeId: `change-${applied.length}`, summary: req.title };
    },
    onLearningEvent: (event) => events.push(event),
  };
  return { disk, applied, events, hooks };
}

const crlf = (text: string) => text.replace(/\n/g, "\r\n");

async function prepare(
  provider: LLMProviderGateway,
  host: ReturnType<typeof fakeHost>,
  mode: "teach" | "fast",
  vault = new StagingVault()
) {
  const engine = new GuidedRevealEngine(provider, host.hooks, vault);
  const result = await engine.prepare({
    rawPrompt: "Make the calc functions reject invalid input",
    workspaceContext: { workspaceId: "ws-m8", files: new Map(host.disk) },
    mode,
    budget: { maxTokens: 1_000_000, maxCalls: 100, timeoutMs: 60_000 },
  });
  if (!result.ok) throw new Error(result.reason);
  return { engine, view: result.view, vault };
}

/** Moves the current piece to L4 (by revealing) and applies it. */
async function revealAndApply(engine: GuidedRevealEngine, view: GuidedSessionView): Promise<GuidedSessionView> {
  const pieceId = view.current!.pieceId;
  if (view.current!.level !== "L4") view = await engine.act(view.sessionId, { type: "reveal", pieceId });
  return engine.act(view.sessionId, { type: "apply", pieceId });
}

const SOLUTION = [
  { path: "src/calc.ts", newContent: CALC_STAGED },
  { path: "tests/calc.test.ts", newContent: TEST_STAGED },
];

// ── Hunks ─────────────────────────────────────────────────────────────────────

describe("M8 - hunks", () => {
  it("applying every hunk reproduces the staged file; a subset applies only those changes", () => {
    const hunks = computeHunks("src/calc.ts", CALC_ORIGINAL, CALC_STAGED);
    expect(hunks.length).toBe(2);
    expect(applyHunks(CALC_ORIGINAL, hunks)).toBe(CALC_STAGED);

    const firstOnly = applyHunks(CALC_ORIGINAL, [hunks[0]]);
    expect(firstOnly).toContain("Division by zero");
    expect(firstOnly).not.toContain("Number.isFinite");
  });

  it("treats a new file as one hunk", () => {
    const hunks = computeHunks("tests/calc.test.ts", "", TEST_STAGED);
    expect(applyHunks("", hunks)).toBe(TEST_STAGED);
  });

  it("normalizes and restores CRLF line endings", () => {
    const { text, eol } = normalizeEol(crlf(CALC_ORIGINAL));
    expect(eol).toBe("\r\n");
    expect(text).toBe(CALC_ORIGINAL);
    expect(restoreEol(text, eol)).toBe(crlf(CALC_ORIGINAL));
    expect(normalizeEol(CALC_ORIGINAL).eol).toBe("\n");
  });
});

// ── Decomposer ────────────────────────────────────────────────────────────────

describe("M8 - decomposer", () => {
  it("splits by function, covers every change once, and puts tests last", () => {
    const files = [
      { path: "tests/calc.test.ts", originalContent: "", stagedContent: TEST_STAGED },
      { path: "src/calc.ts", originalContent: CALC_ORIGINAL, stagedContent: CALC_STAGED },
    ];
    const pieces = decompose(files);
    expect(pieces.map((p) => p.file)).toEqual(["src/calc.ts", "src/calc.ts", "tests/calc.test.ts"]);
    expect(pieces[0].title).toContain("divide");
    expect(pieces[1].title).toContain("multiply");
    expect(pieces.map((p) => p.order)).toEqual([1, 2, 3]);
    expect(pieces.filter((p) => p.checkpoint).map((p) => p.id)).toEqual([pieces[2].id]);
    expect(checkCoverage(files, pieces)).toBe(true);
  });

  it("orders an imported file before the file that imports it", () => {
    const files = [
      { path: "src/app.ts", originalContent: "", stagedContent: 'import { helper } from "./util";\nexport const x = helper();\n' },
      { path: "src/util.ts", originalContent: "", stagedContent: "export function helper(): number {\n  return 1;\n}\n" },
    ];
    expect(decompose(files).map((p) => p.file)).toEqual(["src/util.ts", "src/app.ts"]);
  });

  it("detects a piece set that drops a change", () => {
    const files = [{ path: "src/calc.ts", originalContent: CALC_ORIGINAL, stagedContent: CALC_STAGED }];
    const pieces = decompose(files);
    expect(checkCoverage(files, pieces.slice(1))).toBe(false);
  });
});

// ── Reveal policy and leak checks ─────────────────────────────────────────────

describe("M8 - reveal policy", () => {
  it("starts at L0 only in Teach mode with a question", () => {
    expect(initialLevel("teach", true)).toBe("L0");
    expect(initialLevel("teach", false)).toBe("L4");
    expect(initialLevel("fast", true)).toBe("L4");
  });

  it("climbs one rung per incorrect answer and reveals on the fourth", () => {
    let level = nextLevel("L0", "answer-incorrect");
    expect(level).toBe("L1");
    level = nextLevel(level, "answer-incorrect");
    expect(level).toBe("L2");
    level = nextLevel(level, "answer-incorrect");
    expect(level).toBe("L3");
    expect(nextLevel(level, "answer-incorrect")).toBe("L4");
    expect(nextLevel("L4", "hint")).toBe("L4");
  });

  it("offers hints up to L2; the last step to L4 is never a hint", () => {
    expect(canHint("L0")).toBe(true);
    expect(canHint("L2")).toBe(true);
    expect(canHint("L3")).toBe(false);
    expect(nextLevel("L3", "hint")).toBe("L3");
  });

  it("flags question text that quotes an added line of the hidden code", () => {
    const diff = '@@ -1,2 +1,3 @@\n export function divide(a: number, b: number): number {\n+  if (b === 0) throw new Error("Division by zero");\n   return a / b;';
    expect(leaksCode(diff, ['Will it run if (b === 0) throw new Error("Division by zero");?'])).toBe(true);
    expect(leaksCode(diff, ["What happens when b is zero?"])).toBe(false);
  });
});

// ── Engine ────────────────────────────────────────────────────────────────────

describe("M8 - GuidedRevealEngine", () => {
  it("stages the whole solution without writing anything, and hides code until L4", async () => {
    const provider = new RoutingProvider(SOLUTION);
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view } = await prepare(provider, host, "teach");

    expect(view.status).toBe("ready");
    expect(view.pieces).toHaveLength(3);
    expect(host.applied).toHaveLength(0);
    expect(host.disk.get("src/calc.ts")).toBe(CALC_ORIGINAL);
    expect(provider.count("solution step")).toBe(1);
    expect(provider.count("explanation step")).toBe(3);
    expect(provider.count("You write one question")).toBe(3);

    const active = await engine.act(view.sessionId, { type: "start" });
    expect(active.current!.level).toBe("L0");
    expect(active.current!.question!.choices).toEqual(question.choices);
    expect(active.current!.reveal).toBeUndefined();
    const serialized = JSON.stringify(active);
    expect(serialized).not.toContain("Division by zero");
    expect(serialized).not.toContain("Number.isFinite");
    expect(serialized).not.toContain("toThrow");
  });

  it("walks L0 → hint → wrong answer → skeleton → reveal, then applies every piece with CRLF preserved", async () => {
    const provider = new RoutingProvider(SOLUTION);
    const host = fakeHost({ "src/calc.ts": crlf(CALC_ORIGINAL) });
    const { engine, view: ready } = await prepare(provider, host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    const pieceId = view.current!.pieceId;

    view = await engine.act(view.sessionId, { type: "hint", pieceId });
    expect(view.current!.level).toBe("L1");
    expect(view.current!.hint).toBe(question.hint);
    expect(view.current!.reveal).toBeUndefined();

    view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: { kind: "choice", index: 0 } });
    expect(view.current!.level).toBe("L2");
    expect(view.current!.feedback!.grade).toBe("incorrect");
    // The key is held back while the learner can still try again.
    expect(view.current!.feedback!.message).not.toContain("It throws an error");
    expect(view.current!.skeleton).toContain("export function divide");
    expect(view.current!.skeleton).not.toContain("Division by zero");

    view = await engine.act(view.sessionId, { type: "reveal", pieceId });
    expect(view.current!.level).toBe("L4");
    expect(view.current!.feedback!.message).toContain("It throws an error");
    expect(view.current!.question).toBeUndefined();
    expect(view.current!.reveal!.diff).toContain('+  if (b === 0) throw new Error("Division by zero");');
    expect(view.current!.reveal!.diff).not.toContain("Number.isFinite");

    view = await engine.act(view.sessionId, { type: "apply", pieceId });
    expect(host.disk.get("src/calc.ts")).toContain("Division by zero");
    expect(host.disk.get("src/calc.ts")).not.toContain("Number.isFinite");
    expect(host.applied[0].range.startLine).toBe(1);

    // Second piece: answer correctly on the first try.
    const second = view.current!.pieceId;
    view = await engine.act(view.sessionId, { type: "answer", pieceId: second, answer: { kind: "choice", index: 1 } });
    expect(view.current!.feedback!.grade).toBe("correct");
    view = await engine.act(view.sessionId, { type: "apply", pieceId: second });

    view = await revealAndApply(engine, view);
    expect(view.status).toBe("complete");
    expect(view.summary).toEqual({ applied: 3, total: 3, questionsAsked: 3, correctFirstTry: 1 });

    expect(host.disk.get("src/calc.ts")).toBe(crlf(CALC_STAGED));
    expect(host.disk.get("tests/calc.test.ts")).toBe(crlf(TEST_STAGED));
    expect(host.events.filter((e) => e.kind === "predicted").map((e) => e.grade)).toEqual(["incorrect", "correct"]);
    expect(host.events.filter((e) => e.kind === "seen")).toHaveLength(3);
  });

  it("ignores actions for a piece that is not current, and Apply before reveal", async () => {
    const provider = new RoutingProvider(SOLUTION);
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(provider, host, "teach");
    const view = await engine.act(ready.sessionId, { type: "start" });
    const [, later] = view.pieces;

    await engine.act(view.sessionId, { type: "apply", pieceId: view.current!.pieceId });
    await engine.act(view.sessionId, { type: "reveal", pieceId: later.id });
    const after = await engine.act(view.sessionId, { type: "apply", pieceId: later.id });

    expect(host.applied).toHaveLength(0);
    expect(after.current!.pieceId).toBe(view.current!.pieceId);
    expect(after.current!.level).toBe("L0");
  });

  it("Fast mode asks no questions and reveals each piece directly", async () => {
    const provider = new RoutingProvider(SOLUTION);
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(provider, host, "fast");
    expect(provider.count("You write one question")).toBe(0);

    let view = await engine.act(ready.sessionId, { type: "start" });
    expect(view.current!.level).toBe("L4");
    expect(view.current!.question).toBeUndefined();
    while (view.status === "active") view = await revealAndApply(engine, view);
    expect(view.summary).toEqual({ applied: 3, total: 3, questionsAsked: 0, correctFirstTry: 0 });
    expect(host.disk.get("src/calc.ts")).toBe(CALC_STAGED);
  });

  it("marks the session stale instead of overwriting a file the user changed", async () => {
    const provider = new RoutingProvider(SOLUTION);
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(provider, host, "fast");
    const view = await engine.act(ready.sessionId, { type: "start" });

    const edited = CALC_ORIGINAL.replace("return a / b;", "return a / b || 0;");
    host.disk.set("src/calc.ts", edited);
    const stale = await engine.act(view.sessionId, { type: "apply", pieceId: view.current!.pieceId });

    expect(stale.status).toBe("stale");
    expect(stale.message).toContain("src/calc.ts changed");
    expect(host.applied).toHaveLength(0);
    expect(host.disk.get("src/calc.ts")).toBe(edited);
  });

  it("abandon discards unapplied staged code and writes nothing more", async () => {
    const provider = new RoutingProvider(SOLUTION);
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready, vault } = await prepare(provider, host, "fast");
    let view = await engine.act(ready.sessionId, { type: "start" });
    view = await revealAndApply(engine, view);
    expect(host.applied).toHaveLength(1);

    view = await engine.act(view.sessionId, { type: "abandon" });
    expect(view.status).toBe("abandoned");
    expect(view.current).toBeUndefined();

    const session = vault.get(view.sessionId)!;
    expect(session.files.size).toBe(0);
    const unapplied = session.pieces.filter((p) => p.state !== "applied");
    expect(unapplied.every((p) => p.diff === "" && p.hunks.length === 0)).toBe(true);
    expect(host.applied).toHaveLength(1);
  });

  it("falls back to revealing directly when a question would leak the code", async () => {
    const leaky = new RoutingProvider(SOLUTION);
    const original = leaky.generateText.bind(leaky);
    leaky.generateText = async (req) => {
      if ((req.system ?? "").includes("You write one question")) {
        leaky.requests.push(req);
        const body = { ...question, prompt: 'Does `if (b === 0) throw new Error("Division by zero");` run first?' };
        return { text: JSON.stringify(body), tokensUsed: { prompt: 1, completion: 1, total: 2 } };
      }
      return original(req);
    };
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(leaky, host, "teach");
    const view = await engine.act(ready.sessionId, { type: "start" });
    expect(view.current!.level).toBe("L4");
    expect(view.current!.question).toBeUndefined();
  });

  it("fails cleanly when the solution touches a file it was not shown", async () => {
    const provider = new RoutingProvider([{ path: "src/other.ts", newContent: "export const y = 2;\n" }]);
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL, "src/other.ts": "export const y = 1;\n", "README.md": "readme" });
    const engine = new GuidedRevealEngine(provider, host.hooks);
    const result = await engine.prepare({
      rawPrompt: "Make divide in calc throw on zero",
      workspaceContext: { workspaceId: "ws-m8", files: new Map(host.disk) },
      mode: "teach",
      budget: { maxTokens: 1_000_000, maxCalls: 100, timeoutMs: 60_000 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("which it was not shown");
    expect(host.applied).toHaveLength(0);
  });

  it("runs end to end offline with the mock provider", async () => {
    const host = fakeHost({ "src/calc.ts": CALC_ORIGINAL });
    const { engine, view: ready } = await prepare(new MockLLMProvider("stub"), host, "teach");
    let view = await engine.act(ready.sessionId, { type: "start" });
    while (view.status === "active") view = await revealAndApply(engine, view);
    expect(view.status).toBe("complete");
    expect(host.disk.get("src/calc.ts")).toContain("[CoachELA offline placeholder]");
  });
});
