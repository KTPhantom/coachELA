import { describe, it, expect } from "vitest";
import {
  GuidedRevealEngine,
  StagingVault,
  SNAPSHOT_VERSION,
  sameCode,
  type GuidedHooks,
  type GuidedLearningEvent,
  type KeyCheckRequest,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
  type SessionSnapshot,
} from "../packages/agent-runtime/src/index.js";
import type { GuidedSessionView } from "../packages/contracts/src/index.js";
import { GuidedSessionStore, MAX_SAVED_SESSIONS } from "../apps/vscode-extension/src/session-store.js";
import { runKeyCheck } from "../apps/vscode-extension/src/key-checker.js";
import { isWriteMyself, parseChatInput, renderSession } from "../apps/vscode-extension/src/chat-format.js";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const GUARD = '  if (b === 0) throw new Error("Division by zero");';
const FINITE = "  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;";

const calc = (opts: { guard?: string; finite?: boolean } = {}) => [
  "export function divide(a: number, b: number): number {",
  ...(opts.guard ? [opts.guard] : []),
  "  return a / b;",
  "}",
  "",
  "export function multiply(a: number, b: number): number {",
  ...(opts.finite ? [FINITE] : []),
  "  return a * b;",
  "}",
  "",
].join("\n");

const ORIGINAL = calc();
const STAGED = calc({ guard: GUARD, finite: true });
const TEST_STAGED = 'import { divide } from "../src/calc";\n\nit("throws on zero", () => expect(() => divide(1, 0)).toThrow());\n';
const HIDDEN = ["Division by zero", "Number.isFinite", "toThrow"];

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

const EMPTY = { choices: [] as string[], answerIndex: 0, answerKey: "", items: [] as string[], check: "" };
const choiceQuestion = {
  ...EMPTY,
  type: "predict-choice",
  prompt: "After this change, what should happen when the second argument is zero?",
  choices: ["It returns Infinity", "It throws an error", "It returns zero"],
  answerIndex: 1,
  explanation: "Throwing makes the invalid input visible to the caller.",
  hint: "Think about how the caller would notice that something went wrong.",
};
const valueQuestion = {
  ...EMPTY,
  type: "predict-value",
  prompt: "After this change, what does the calculation give back for a zero second argument?",
  answerKey: "Infinity",
  check: "divide(1, 0)",
  explanation: "Dividing by zero in JavaScript gives Infinity.",
  hint: "Think about how floating-point division treats zero.",
};

/** The first calc piece is a checkpoint, so Write it myself is offered mid-session. */
const GROUPING = {
  pieces: [
    { title: "Reject a zero divisor", hunkIds: ["src/calc.ts#h0"], checkpoint: true },
    { title: "Reject non-finite input", hunkIds: ["src/calc.ts#h1"], checkpoint: false },
    { title: "Test the guard", hunkIds: ["tests/calc.test.ts#h0"], checkpoint: true },
  ],
};

type Handler = (req: LLMRequest) => unknown;

class FakeProvider implements LLMProviderGateway {
  public readonly isLive = true;
  public readonly requests: LLMRequest[] = [];
  public handlers: Record<string, Handler> = {
    "solution step": () => ({ files: [{ path: "src/calc.ts", newContent: STAGED }, { path: "tests/calc.test.ts", newContent: TEST_STAGED }], assumptions: [] }),
    "explanation step": () => explanation,
    "You write one question": () => choiceQuestion,
    "decomposition step": () => GROUPING,
  };

  constructor(public readonly name = "fake") {}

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

function fakeHost(extra: Partial<GuidedHooks> = {}) {
  const disk = new Map<string, string>([["src/calc.ts", ORIGINAL], ["README.md", "# calc\n"]]);
  const events: GuidedLearningEvent[] = [];
  const trials: Array<{ file: string; content: string }> = [];
  let trialResult = { passed: true, output: "1 passed" };
  const hooks: GuidedHooks = {
    readFile: async (path) => disk.get(path),
    applyPiece: async (req) => {
      disk.set(req.file, req.newContent);
      return { applied: true, changeId: `change-${req.pieceId}`, summary: req.title };
    },
    readWorkspace: async () => ({ workspaceId: "ws-m11", files: new Map(disk) }),
    verifier: { command: "npm test", run: async () => ({ passed: true, output: "ok" }) },
    trial: async (req) => {
      trials.push(req);
      return trialResult;
    },
    onLearningEvent: (event) => events.push(event),
    ...extra,
  };
  return { disk, events, trials, hooks, failTrials: (output: string) => (trialResult = { passed: false, output }) };
}

async function prepare(provider: FakeProvider, host: ReturnType<typeof fakeHost>, mode: "teach" | "fast" = "teach", vault = new StagingVault()) {
  const engine = new GuidedRevealEngine(provider, host.hooks, vault);
  const result = await engine.prepare({
    rawPrompt: "Make the calc functions reject invalid input",
    workspaceContext: { workspaceId: "ws-m11", files: new Map(host.disk) },
    mode,
    budget: { maxTokens: 1_000_000, maxCalls: 100, timeoutMs: 60_000 },
  });
  if (!result.ok) throw new Error(result.reason);
  return { engine, vault, view: result.view };
}

async function finish(engine: GuidedRevealEngine, view: GuidedSessionView): Promise<GuidedSessionView> {
  for (let i = 0; i < 20 && view.status !== "complete"; i++) {
    if (view.verification) {
      view = await engine.act(view.sessionId, { type: "skip-verify" });
      continue;
    }
    const pieceId = view.current!.pieceId;
    if (view.current!.level !== "L4") view = await engine.act(view.sessionId, { type: "reveal", pieceId });
    view = await engine.act(view.sessionId, { type: "apply", pieceId });
  }
  return view;
}

const leaks = (view: GuidedSessionView) => HIDDEN.filter((text) => JSON.stringify(view).includes(text));

// ── Persistence ───────────────────────────────────────────────────────────────

describe("M11 - session snapshots and resume", () => {
  it("survives a JSON round trip into a new vault and engine without leaking or losing progress", async () => {
    const host = fakeHost();
    const first = await prepare(new FakeProvider(), host);
    let view = await first.engine.act(first.view.sessionId, { type: "start" });
    view = await first.engine.act(view.sessionId, { type: "answer", pieceId: view.current!.pieceId, answer: { kind: "choice", index: 0 } });
    expect(view.current!.level).toBe("L1");

    const stored: unknown = JSON.parse(JSON.stringify(first.vault.snapshot(view.sessionId)));

    const vault = new StagingVault();
    const engine = new GuidedRevealEngine(new FakeProvider("fake-after-reload"), host.hooks, vault);
    const resumed = engine.resume(stored);
    if (!resumed.ok) throw new Error(resumed.reason);
    expect(resumed.view.provider).toBe("fake-after-reload");
    expect(resumed.view.message).toContain("resumed");
    expect(resumed.view.current).toMatchObject({ pieceId: view.current!.pieceId, level: "L1", hint: choiceQuestion.hint });
    expect(resumed.view.current!.feedback!.grade).toBe("incorrect");
    expect(leaks(resumed.view)).toEqual([]);

    const done = await finish(engine, resumed.view);
    expect(done.status).toBe("complete");
    expect(host.disk.get("src/calc.ts")).toBe(STAGED);
    expect(host.disk.get("tests/calc.test.ts")).toBe(TEST_STAGED);
    expect(done.summary).toMatchObject({ applied: 3, questionsAsked: 3, correctFirstTry: 0 });
  });

  it("asks again for an interrupted run and restarts the budget timer", async () => {
    const host = fakeHost();
    const { vault, view } = await prepare(new FakeProvider(), host);
    const snap = vault.snapshot(view.sessionId) as SessionSnapshot;
    snap.session.status = "needs-attention";
    snap.session.verification = { pieceId: snap.session.pieces[0].id, kind: "checkpoint", command: "old cmd", status: "running", output: "half" };
    snap.session.budget.startedAt = 0;

    const fresh = new StagingVault();
    const resumed = new GuidedRevealEngine(new FakeProvider(), host.hooks, fresh).resume(JSON.parse(JSON.stringify(snap)));
    if (!resumed.ok) throw new Error(resumed.reason);
    expect(resumed.view.verification).toEqual({ pieceId: snap.session.pieces[0].id, kind: "checkpoint", command: "npm test", status: "awaiting-approval" });
    expect(Date.now() - fresh.get(view.sessionId)!.budget.startedAt).toBeLessThan(5_000);
  });

  it("refuses snapshots from another version or with a broken shape, and saves nothing for finished sessions", async () => {
    const host = fakeHost();
    const { engine, vault, view } = await prepare(new FakeProvider(), host, "fast");
    const snap = vault.snapshot(view.sessionId)!;
    const other = new GuidedRevealEngine(new FakeProvider(), host.hooks, new StagingVault());
    expect(other.resume({ ...snap, version: SNAPSHOT_VERSION + 1 }).ok).toBe(false);
    expect(other.resume({ ...snap, session: { ...snap.session, files: "nope" } }).ok).toBe(false);
    expect(other.resume(null).ok).toBe(false);

    const done = await finish(engine, await engine.act(view.sessionId, { type: "start" }));
    expect(done.status).toBe("complete");
    expect(vault.snapshot(view.sessionId)).toBeUndefined();
  });
});

describe("M11 - saved session store", () => {
  function memento() {
    const data = new Map<string, unknown>();
    return { data, get: <T>(key: string) => data.get(key) as T | undefined, update: async (key: string, value: unknown) => void data.set(key, value) };
  }
  const snap = (id: string, savedAt: string): SessionSnapshot => ({
    version: SNAPSHOT_VERSION,
    savedAt,
    session: { sessionId: id, goal: `goal ${id}`, status: "active", pieces: [{ state: "applied" }, { state: "hidden" }] } as unknown as SessionSnapshot["session"],
  });

  it("keeps the newest sessions, lists them without code, and deletes on finish or clear", async () => {
    const m = memento();
    const store = new GuidedSessionStore(m);
    for (let i = 0; i < MAX_SAVED_SESSIONS + 1; i++) await store.save(`s${i}`, snap(`s${i}`, `2026-12-0${i + 1}T00:00:00Z`));
    const list = store.list();
    expect(list.map((s) => s.sessionId)).toEqual(["s5", "s4", "s3", "s2", "s1"]);
    expect(list[0]).toEqual({ sessionId: "s5", goal: "goal s5", savedAt: "2026-12-06T00:00:00Z", status: "active", applied: 1, total: 2 });
    expect(store.load("s0")).toBeUndefined();

    await store.save("s5", undefined);
    expect(store.list().map((s) => s.sessionId)).not.toContain("s5");
    await store.clear();
    expect(store.list()).toEqual([]);
  });
});

// ── Write it myself ───────────────────────────────────────────────────────────

describe("M11 - Write it myself", () => {
  it("is offered only on checkpoint pieces when the host can run trials", async () => {
    const host = fakeHost();
    const { engine, view } = await prepare(new FakeProvider(), host);
    let v = await engine.act(view.sessionId, { type: "start" });
    expect(v.current!.canWriteMyself).toBe(true);
    v = await engine.act(v.sessionId, { type: "reveal", pieceId: v.current!.pieceId });
    v = await engine.act(v.sessionId, { type: "apply", pieceId: v.current!.pieceId });
    v = await engine.act(v.sessionId, { type: "skip-verify" });
    expect(v.current!.canWriteMyself).toBeUndefined();

    const noTrial = fakeHost({ trial: undefined });
    const other = await prepare(new FakeProvider(), noTrial);
    expect((await other.engine.act(other.view.sessionId, { type: "start" })).current!.canWriteMyself).toBeUndefined();
  });

  it("accepts a version that matches CoachELA's (ignoring whitespace) without running anything", async () => {
    expect(sameCode("a();  \r\n\r\nb();\n", "a();\nb();")).toBe(true);
    expect(sameCode("  a();", "a();")).toBe(false);

    const provider = new FakeProvider();
    const host = fakeHost();
    const { engine, view } = await prepare(provider, host);
    let v = await engine.act(view.sessionId, { type: "start" });
    const pieceId = v.current!.pieceId;
    const mine = calc({ guard: GUARD }).replace(/\n/g, "   \r\n") + "\r\n";
    v = await engine.act(v.sessionId, { type: "submit-own", pieceId, content: mine });
    expect(host.trials).toEqual([]);
    expect(v.current).toMatchObject({ level: "L4", ownVersionPassed: true, feedback: { grade: "correct" } });
    expect(host.events.some((e) => e.kind === "modified" && e.pieceId === pieceId)).toBe(true);

    v = await engine.act(v.sessionId, { type: "apply-own", pieceId });
    expect(sameCode(host.disk.get("src/calc.ts")!, calc({ guard: GUARD }))).toBe(true);
    expect(host.events.some((e) => e.kind === "tested" && e.pieceId === pieceId)).toBe(true);
    // The rest was written against CoachELA's version, so it is regenerated against the learner's.
    expect(provider.count("solution step")).toBe(2);
    expect(v.status).toBe("active");
    expect(v.pieces[0]).toMatchObject({ id: pieceId, state: "applied" });
    expect(v.pieces.slice(1).every((p) => p.id.startsWith("g1-"))).toBe(true);
    expect((await finish(engine, v)).status).toBe("complete");
  });

  it("asks before a trial run of a different version; a pass lets the learner choose which to apply", async () => {
    const host = fakeHost();
    const { engine, view } = await prepare(new FakeProvider(), host);
    let v = await engine.act(view.sessionId, { type: "start" });
    const pieceId = v.current!.pieceId;
    const mine = calc({ guard: '  if (!b) throw new RangeError("b must not be zero");' });

    v = await engine.act(v.sessionId, { type: "submit-own", pieceId, content: mine });
    expect(v.verification).toEqual({ pieceId, kind: "own-code", command: "npm test", status: "awaiting-approval" });
    expect(v.current).toBeUndefined();
    expect(host.trials).toEqual([]);
    expect(host.disk.get("src/calc.ts")).toBe(ORIGINAL);

    v = await engine.act(v.sessionId, { type: "verify" });
    expect(host.trials).toEqual([{ file: "src/calc.ts", content: mine }]);
    expect(v.verification).toBeUndefined();
    expect(v.current).toMatchObject({ level: "L4", ownVersionPassed: true });
    expect(v.current!.feedback!.message).toContain("compare it with CoachELA's version");

    // Either version may be applied; CoachELA's keeps the session on its own pieces.
    v = await engine.act(v.sessionId, { type: "apply", pieceId });
    expect(host.disk.get("src/calc.ts")).toBe(calc({ guard: GUARD }));
  });

  it("a failing trial climbs the ladder; cancelling does not advance; unchanged and stale versions are refused", async () => {
    const host = fakeHost();
    const { engine, view } = await prepare(new FakeProvider(), host);
    let v = await engine.act(view.sessionId, { type: "start" });
    const pieceId = v.current!.pieceId;

    v = await engine.act(v.sessionId, { type: "submit-own", pieceId, content: ORIGINAL });
    expect(v.message).toContain("same as");
    expect(v.current!.feedback).toBeUndefined();

    const broken = calc({ guard: "  if (b === 0) throw oops;" });
    v = await engine.act(v.sessionId, { type: "submit-own", pieceId, content: broken });
    v = await engine.act(v.sessionId, { type: "skip-verify" });
    expect(v.message).toContain("cancelled");
    expect(v.current!.pieceId).toBe(pieceId);

    host.failTrials("FAIL src/calc.test.ts\nReferenceError: oops is not defined");
    v = await engine.act(v.sessionId, { type: "submit-own", pieceId, content: broken });
    v = await engine.act(v.sessionId, { type: "verify" });
    expect(v.current).toMatchObject({ level: "L1", feedback: { grade: "incorrect" } });
    expect(v.current!.feedback!.message).toContain("oops is not defined");
    expect(leaks(v)).toEqual([]);

    // A pass, then the real file changes before Apply: the learner must check again.
    const okHost = fakeHost();
    const ok = await prepare(new FakeProvider(), okHost);
    let w = await ok.engine.act(ok.view.sessionId, { type: "start" });
    const id = w.current!.pieceId;
    w = await ok.engine.act(w.sessionId, { type: "submit-own", pieceId: id, content: calc({ guard: "  if (!b) throw new Error('zero');" }) });
    w = await ok.engine.act(w.sessionId, { type: "verify" });
    okHost.disk.set("src/calc.ts", `// edited\n${ORIGINAL}`);
    w = await ok.engine.act(w.sessionId, { type: "apply-own", pieceId: id });
    expect(w.message).toContain("Check it again");
    expect(w.current!.ownVersionPassed).toBeUndefined();
    expect(okHost.disk.get("src/calc.ts")).toBe(`// edited\n${ORIGINAL}`);
  });
});

// ── Answer-key checks ─────────────────────────────────────────────────────────

describe("M11 - sandbox-verified answer keys", () => {
  function keyHost() {
    const requests: KeyCheckRequest[] = [];
    const host = fakeHost({
      checkKey: async (req) => {
        requests.push(req);
        if (req.module === "tests/calc.test.ts") return { ok: false, reason: "No runner" };
        // The divide piece matches its key; the multiply piece's run disagrees.
        return req.files.get("src/calc.ts")!.includes("Number.isFinite") ? { ok: true, value: "NaN" } : { ok: true, value: "Infinity" };
      },
    });
    return { host, requests };
  }

  it("asks first, confirms matching keys, drops questions the run contradicts, and labels the rest", async () => {
    const { host, requests } = keyHost();
    const provider = new FakeProvider();
    provider.handlers["You write one question"] = () => valueQuestion;
    const { engine, view } = await prepare(provider, host);
    expect(view.keyCheck).toEqual({ status: "available", count: 3 });
    expect(requests).toEqual([]);

    let v = await engine.act(view.sessionId, { type: "check-keys" });
    expect(v.status).toBe("ready");
    expect(v.keyCheck).toEqual({ status: "done", count: 3, confirmed: 1, dropped: 1, unverified: 1 });
    expect(v.message).toContain("1 confirmed");

    // Each check sees the workspace plus the solution as of its own piece, never later pieces.
    expect(requests[0]).toMatchObject({ module: "src/calc.ts", expression: "divide(1, 0)" });
    expect(requests[0].files.get("src/calc.ts")).toBe(calc({ guard: GUARD }));
    expect(requests[0].files.get("README.md")).toBe("# calc\n");
    expect(requests[0].files.has("tests/calc.test.ts")).toBe(true);
    expect(requests[0].files.get("tests/calc.test.ts")).toBe("");
    expect(requests[1].files.get("src/calc.ts")).toBe(STAGED);

    v = await engine.act(v.sessionId, { type: "check-keys" });
    expect(requests).toHaveLength(3);

    v = await engine.act(v.sessionId, { type: "start" });
    expect(v.keyCheck).toBeUndefined();
    v = await engine.act(v.sessionId, { type: "answer", pieceId: v.current!.pieceId, answer: { kind: "text", text: "infinity" } });
    expect(v.current!.feedback).toMatchObject({ grade: "correct", keyVerified: true });
    v = await engine.act(v.sessionId, { type: "apply", pieceId: v.current!.pieceId });
    v = await engine.act(v.sessionId, { type: "skip-verify" });
    // The contradicted question was dropped, so this piece opens revealed.
    expect(v.current).toMatchObject({ level: "L4" });
    expect(v.current!.question).toBeUndefined();
  });

  it("offers no check without a host runner or without runnable checks", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write one question"] = () => valueQuestion;
    expect((await prepare(provider, fakeHost())).view.keyCheck).toBeUndefined();
    expect((await prepare(new FakeProvider(), keyHost().host)).view.keyCheck).toBeUndefined();
  });

  it("runs a check in a temporary folder and refuses paths that leave it", async () => {
    const files = new Map([
      ["src/calc.mjs", "export const half = (x) => x / 2;\nexport const greet = (n) => 'hi ' + n;\n"],
      ["../escape.mjs", "export {};"],
    ]);
    expect(await runKeyCheck({ files, module: "src/calc.mjs", expression: "half(7)" })).toEqual({ ok: true, value: "3.5" });
    expect(await runKeyCheck({ files, module: "src/calc.mjs", expression: "greet('a')" })).toEqual({ ok: true, value: '"hi a"' });
    const thrown = await runKeyCheck({ files, module: "src/calc.mjs", expression: "missing()" });
    expect(thrown).toMatchObject({ ok: false, reason: expect.stringContaining("ReferenceError") });
    expect(await runKeyCheck({ files, module: "src/calc.rb", expression: "1" })).toMatchObject({ ok: false });
  }, 30_000);
});

// ── Chat controls ─────────────────────────────────────────────────────────────

describe("M11 - chat controls for R4", () => {
  it("offers and parses key checks, Write it myself, and applying the learner's version", async () => {
    const provider = new FakeProvider();
    provider.handlers["You write one question"] = () => valueQuestion;
    const host = fakeHost({ checkKey: async () => ({ ok: true, value: "Infinity" }) });
    const { engine, view } = await prepare(provider, host);

    expect(renderSession(view).buttons.map((b) => b.text)).toContain("check keys");
    expect(parseChatInput(view, "check keys")).toEqual({ type: "check-keys" });

    let v = await engine.act(view.sessionId, { type: "start" });
    const pieceId = v.current!.pieceId;
    expect(renderSession(v).buttons.map((b) => b.text)).toEqual(expect.arrayContaining(["write it myself", "check my version"]));
    expect(isWriteMyself("Write it myself!")).toBe(true);
    expect(parseChatInput(v, "check my version")).toEqual({ type: "submit-own", pieceId });
    expect(parseChatInput(v, "apply mine")).toBeUndefined();

    v = await engine.act(v.sessionId, { type: "submit-own", pieceId, content: calc({ guard: "  if (!b) throw new Error('zero');" }) });
    expect(renderSession(v).markdown).toContain("**Your version.**");
    v = await engine.act(v.sessionId, { type: "verify" });
    const rendered = renderSession(v);
    expect(rendered.buttons.map((b) => b.title)).toEqual(expect.arrayContaining(["Apply my version", "Apply CoachELA's version"]));
    expect(parseChatInput(v, "apply mine")).toEqual({ type: "apply-own", pieceId });
  });
});
