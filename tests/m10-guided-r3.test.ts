import { describe, it, expect, beforeEach } from "vitest";
import * as vscode from "vscode";
import {
  GuidedRevealEngine,
  StagingVault,
  computeHunks,
  extractJsonObject,
  rebaseHunks,
  type GuidedHooks,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
} from "../packages/agent-runtime/src/index.js";
import type { GuidedSessionView } from "../packages/contracts/src/index.js";
import { fence, parseChatInput, renderSession } from "../apps/vscode-extension/src/chat-format.js";
import { VSCodeLanguageModelProvider } from "../apps/vscode-extension/src/vscode-lm-provider.js";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const GUARD = '  if (b === 0) throw new Error("Division by zero");';
const FINITE = "  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;";

const calc = (opts: { guard?: boolean; finite?: boolean; divReturn?: string; mulReturn?: string } = {}) => [
  "export function divide(a: number, b: number): number {",
  ...(opts.guard ? [GUARD] : []),
  `  ${opts.divReturn ?? "return a / b;"}`,
  "}",
  "",
  "export function multiply(a: number, b: number): number {",
  ...(opts.finite ? [FINITE] : []),
  `  ${opts.mulReturn ?? "return a * b;"}`,
  "}",
  "",
].join("\n");

const ORIGINAL = calc();
const STAGED = calc({ guard: true, finite: true });
const TEST_STAGED = 'import { divide } from "../src/calc";\n\nit("throws on zero", () => expect(() => divide(1, 0)).toThrow());\n';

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
  prompt: "After this change, what should happen when the second argument is zero?",
  choices: ["It returns Infinity", "It throws an error", "It returns zero"],
  answerIndex: 1,
  answerKey: "",
  items: [] as string[],
  explanation: "Throwing makes the invalid input visible to the caller.",
  hint: "Think about how the caller would notice that something went wrong.",
};

class FakeProvider implements LLMProviderGateway {
  public readonly name = "fake";
  public readonly isLive = true;
  public readonly requests: LLMRequest[] = [];
  public solution: (req: LLMRequest) => Array<{ path: string; newContent: string }> = () => [
    { path: "src/calc.ts", newContent: STAGED },
    { path: "tests/calc.test.ts", newContent: TEST_STAGED },
  ];

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    this.requests.push(req);
    const system = req.system ?? "";
    let body: unknown;
    if (system.includes("solution step")) body = { files: this.solution(req), assumptions: ["Inputs are numbers"] };
    else if (system.includes("explanation step")) body = explanation;
    else if (system.includes("You write one question")) body = choiceQuestion;
    else throw new Error("not routed");
    return { text: JSON.stringify(body), model: "fake", tokensUsed: { prompt: 5, completion: 5, total: 10 } };
  }
}

function fakeHost(files: Record<string, string>, withWorkspace = true) {
  const disk = new Map(Object.entries(files));
  const applied: string[] = [];
  const hooks: GuidedHooks = {
    readFile: async (path) => disk.get(path),
    applyPiece: async (req) => {
      disk.set(req.file, req.newContent);
      applied.push(req.pieceId);
      return { applied: true, changeId: `change-${req.pieceId}`, summary: req.title };
    },
    ...(withWorkspace ? { readWorkspace: async () => ({ workspaceId: "ws-m10", files: new Map(disk) }) } : {}),
  };
  return { disk, applied, hooks };
}

async function prepare(provider: LLMProviderGateway, host: ReturnType<typeof fakeHost>, mode: "teach" | "fast" = "fast") {
  const engine = new GuidedRevealEngine(provider, host.hooks, new StagingVault());
  const result = await engine.prepare({
    rawPrompt: "Make the calc functions reject invalid input",
    workspaceContext: { workspaceId: "ws-m10", files: new Map(host.disk) },
    mode,
    budget: { maxTokens: 1_000_000, maxCalls: 100, timeoutMs: 60_000 },
  });
  if (!result.ok) throw new Error(result.reason);
  return { engine, view: await engine.act(result.view.sessionId, { type: "start" }) };
}

const apply = (engine: GuidedRevealEngine, view: GuidedSessionView) =>
  engine.act(view.sessionId, { type: "apply", pieceId: view.current!.pieceId });

// ── Rebase ────────────────────────────────────────────────────────────────────

describe("M10 - rebase by context", () => {
  const hunks = computeHunks("src/calc.ts", ORIGINAL, STAGED);

  it("places a piece after an unrelated edit elsewhere in the file", () => {
    const withComment = `// calculator helpers\n${ORIGINAL}`;
    const result = rebaseHunks(ORIGINAL, [], [hunks[0]], withComment);
    expect(result).toEqual({ ok: true, content: `// calculator helpers\n${calc({ guard: true })}` });

    const editedMultiply = calc({ mulReturn: "return b * a;" });
    expect(rebaseHunks(ORIGINAL, [], [hunks[0]], editedMultiply)).toEqual({
      ok: true, content: calc({ guard: true, mulReturn: "return b * a;" }),
    });
  });

  it("accounts for earlier applied pieces of the same file", () => {
    const current = `// top\n${calc({ guard: true })}`;
    const result = rebaseHunks(ORIGINAL, [hunks[0]], [hunks[1]], current);
    expect(result).toEqual({ ok: true, content: `// top\n${STAGED}` });
  });

  it("refuses when the anchor lines were edited or appear twice", () => {
    const edited = rebaseHunks(ORIGINAL, [], [hunks[0]], calc({ divReturn: "return a / b || 0;" }));
    expect(edited).toMatchObject({ ok: false, reason: expect.stringContaining("edited") });
    const doubled = rebaseHunks(ORIGINAL, [], [hunks[0]], `${ORIGINAL}\n${ORIGINAL}`);
    expect(doubled).toMatchObject({ ok: false, reason: expect.stringContaining("more than once") });
  });
});

// ── Engine: drift and regeneration ────────────────────────────────────────────

describe("M10 - engine drift handling", () => {
  it("applies every piece through a rebase when the user edited elsewhere", async () => {
    const host = fakeHost({ "src/calc.ts": ORIGINAL });
    let { engine, view } = await prepare(new FakeProvider(), host);
    host.disk.set("src/calc.ts", `// calculator helpers\n${ORIGINAL}`);
    while (view.status === "active") view = await apply(engine, view);
    expect(view.status).toBe("complete");
    expect(host.disk.get("src/calc.ts")).toBe(`// calculator helpers\n${STAGED}`);
  });

  it("without a readWorkspace hook, a conflict can only be abandoned", async () => {
    const host = fakeHost({ "src/calc.ts": ORIGINAL }, false);
    let { engine, view } = await prepare(new FakeProvider(), host);
    host.disk.set("src/calc.ts", calc({ divReturn: "return a / b || 0;" }));
    view = await apply(engine, view);
    expect(view.status).toBe("stale");
    expect(view.message).toContain("Abandon this session");
    view = await engine.act(view.sessionId, { type: "regenerate" });
    expect(view.status).toBe("stale");
    expect(view.message).toContain("not available");
  });

  it("regenerates the unapplied pieces from the current code and keeps applied ones", async () => {
    const provider = new FakeProvider();
    const host = fakeHost({ "src/calc.ts": ORIGINAL });
    let { engine, view } = await prepare(provider, host);

    view = await apply(engine, view);
    expect(host.disk.get("src/calc.ts")).toBe(calc({ guard: true }));

    // The learner edits multiply's return line: piece 2's anchor.
    host.disk.set("src/calc.ts", calc({ guard: true, mulReturn: "return a * b || 0;" }));
    view = await apply(engine, view);
    expect(view.status).toBe("stale");
    expect(view.message).toContain("Regenerate");

    provider.solution = () => [
      { path: "src/calc.ts", newContent: calc({ guard: true, finite: true, mulReturn: "return a * b || 0;" }) },
      { path: "tests/calc.test.ts", newContent: TEST_STAGED },
    ];
    view = await engine.act(view.sessionId, { type: "regenerate" });
    expect(view.status).toBe("active");
    const solutionPrompts = provider.requests.filter((r) => (r.system ?? "").includes("solution step"));
    expect(solutionPrompts).toHaveLength(2);
    expect(solutionPrompts[1].prompt).toContain("already in the files");
    expect(view.pieces[0].state).toBe("applied");
    expect(view.pieces.slice(1).map((p) => p.id.startsWith("g1-"))).toEqual([true, true]);
    expect(view.pieces.map((p) => p.order)).toEqual([1, 2, 3]);
    expect(view.current!.pieceId).toBe(view.pieces[1].id);

    while (view.status === "active") view = await apply(engine, view);
    expect(view.status).toBe("complete");
    expect(host.disk.get("src/calc.ts")).toBe(calc({ guard: true, finite: true, mulReturn: "return a * b || 0;" }));
    expect(host.disk.get("tests/calc.test.ts")).toBe(TEST_STAGED);
  });
});

// ── vscode.lm provider ────────────────────────────────────────────────────────

describe("M10 - VS Code language model provider", () => {
  const lm = (vscode as unknown as { lm: { models: unknown[] } }).lm;

  function fakeModel(replies: string[], family = "gpt-4o", vendor = "copilot") {
    const sent: Array<Array<{ content: string }>> = [];
    return {
      sent,
      model: {
        id: `${vendor}-${family}`, name: family, vendor, family,
        countTokens: async (input: string | { content: string }) => (typeof input === "string" ? input : input.content).length,
        sendRequest: async (messages: Array<{ content: string }>) => {
          sent.push(messages);
          const reply = replies.shift() ?? "";
          return { text: (async function* () { yield reply.slice(0, 5); yield reply.slice(5); })() };
        },
      },
    };
  }

  beforeEach(() => {
    lm.models = [];
  });

  it("extracts JSON from fenced or chatty replies, ignoring braces inside strings", () => {
    expect(extractJsonObject('Sure!\n```json\n{"a": "x } y", "b": {"c": 1}}\n```')).toBe('{"a": "x } y", "b": {"c": 1}}');
    expect(extractJsonObject("{broken {\"ok\": true}")).toBe('{"ok": true}');
    expect(extractJsonObject("no json here")).toBeUndefined();
  });

  it("prefers a Copilot model, honours a configured family, and is undefined with none", async () => {
    expect(await VSCodeLanguageModelProvider.create()).toBeUndefined();
    lm.models = [fakeModel([], "llama", "other").model, fakeModel([], "gpt-4o").model, fakeModel([], "claude-x").model];
    expect((await VSCodeLanguageModelProvider.create())!.name).toBe("vscode-lm:copilot/gpt-4o");
    expect((await VSCodeLanguageModelProvider.create("claude-x"))!.name).toBe("vscode-lm:copilot/claude-x");
  });

  it("puts the schema in the prompt, extracts the object, and retries once on bad JSON", async () => {
    const { model, sent } = fakeModel(["I think the answer is yes.", 'Here: {"answer": 42}']);
    lm.models = [model];
    const provider = (await VSCodeLanguageModelProvider.create())!;
    const response = await provider.generateText({ system: "Be helpful.", prompt: "Q?", jsonSchema: { type: "object" } });
    expect(response.text).toBe('{"answer": 42}');
    expect(sent).toHaveLength(2);
    expect(sent[0][0].content).toContain('"type":"object"');
    expect(sent[1][1].content).toContain("did not contain a valid JSON object");
    expect(response.tokensUsed!.total).toBeGreaterThan(0);
  });

  it("raises a ProviderError when the retry still has no JSON", async () => {
    const { model } = fakeModel(["nope", "still nope"]);
    lm.models = [model];
    const provider = (await VSCodeLanguageModelProvider.create())!;
    await expect(provider.generateText({ prompt: "Q?", jsonSchema: { type: "object" } })).rejects.toThrow("did not return a JSON object");
  });
});

// ── Chat rendering ────────────────────────────────────────────────────────────

describe("M10 - @coachela chat rendering", () => {
  it("never renders code a level hides, L0 through L3, and shows the diff at L4", async () => {
    const host = fakeHost({ "src/calc.ts": ORIGINAL });
    let { engine, view } = await prepare(new FakeProvider(), host, "teach");
    const pieceId = view.current!.pieceId;
    for (let i = 0; i < 3; i++) {
      const { markdown } = renderSession(view);
      expect(markdown).not.toContain("Division by zero");
      expect(markdown).not.toContain("Number.isFinite");
      view = await engine.act(view.sessionId, { type: "answer", pieceId, answer: { kind: "choice", index: 0 } });
    }
    expect(view.current!.level).toBe("L3");
    expect(renderSession(view).markdown).toContain("____");
    expect(renderSession(view).markdown).not.toContain("Division by zero");

    view = await engine.act(view.sessionId, { type: "reveal", pieceId });
    const revealed = renderSession(view);
    expect(revealed.markdown).toContain("Division by zero");
    expect(revealed.buttons.map((b) => b.text)).toContain("apply");
  });

  it("offers one button per choice and parses typed answers and control words", async () => {
    const host = fakeHost({ "src/calc.ts": ORIGINAL });
    const { view } = await prepare(new FakeProvider(), host, "teach");
    const pieceId = view.current!.pieceId;
    const { buttons } = renderSession(view);
    expect(buttons.slice(0, 3).map((b) => b.text)).toEqual(["A", "B", "C"]);

    expect(parseChatInput(view, "b")).toEqual({ type: "answer", pieceId, answer: { kind: "choice", index: 1 } });
    expect(parseChatInput(view, "3")).toEqual({ type: "answer", pieceId, answer: { kind: "choice", index: 2 } });
    expect(parseChatInput(view, "E")).toBeUndefined();
    expect(parseChatInput(view, "Show me")).toEqual({ type: "reveal", pieceId });
    expect(parseChatInput(view, "abandon")).toEqual({ type: "abandon" });

    const order: GuidedSessionView = { ...view, current: { ...view.current!, question: { type: "order", prompt: "p", items: ["x", "y", "z"] } } };
    expect(parseChatInput(order, "2 3 1")).toEqual({ type: "answer", pieceId, answer: { kind: "order", order: [1, 2, 0] } });
    expect(parseChatInput(order, "2 3")).toBeUndefined();

    const ready: GuidedSessionView = { ...view, status: "ready", current: undefined };
    expect(parseChatInput(ready, "begin")).toEqual({ type: "start" });
    const verifying: GuidedSessionView = { ...view, verification: { pieceId, command: "npm test", status: "awaiting-approval" } };
    expect(parseChatInput(verifying, "skip verify")).toEqual({ type: "skip-verify" });
    expect(parseChatInput(verifying, "b")).toBeUndefined();
  });

  it("fences content so embedded backticks cannot close the block", () => {
    const block = fence("const s = ```oops```;");
    expect(block.startsWith("````")).toBe(true);
    expect(block.endsWith("````")).toBe(true);
  });
});
