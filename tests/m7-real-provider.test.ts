import { describe, it, expect } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  OPENROUTER_CHAT_URL,
  OpenRouterProvider,
  ProviderError,
  buildUnifiedDiff,
  CodeAgent,
  ExplainabilityAgent,
  IntentAgent,
  OrchestratorEngine,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
} from "../packages/agent-runtime/src/index.js";
import { ContractValidator } from "../packages/explainability/src/index.js";

const ctx = { workspaceId: "ws-m7", taskId: "task-m7" };

// ── Fakes ─────────────────────────────────────────────────────────────────────

/** A live provider that replays scripted JSON responses and records each request. */
class ScriptedProvider implements LLMProviderGateway {
  public readonly name = "scripted";
  public readonly isLive = true;
  public readonly requests: LLMRequest[] = [];

  constructor(private readonly responses: unknown[]) {}

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    this.requests.push(req);
    const next = this.responses.shift();
    if (next === undefined) throw new Error("ScriptedProvider ran out of responses");
    return {
      text: typeof next === "string" ? next : JSON.stringify(next),
      model: "scripted-model",
      tokensUsed: { prompt: 100, completion: 50, total: 150 },
    };
  }
}

/** Minimal stand-in for the Anthropic client's beta streaming surface. */
function fakeAnthropicClient(message: Record<string, unknown>) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        stream: (params: Record<string, unknown>) => {
          calls.push(params);
          return { finalMessage: async () => message };
        },
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

function anthropicMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    stop_details: null,
    content: [{ type: "text", text: '{"ok":true}' }],
    usage: { input_tokens: 40, output_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 0 },
    ...overrides,
  };
}

const validCode = {
  newContent: "export function divide(a: number, b: number): number {\n  if (b === 0) throw new Error(\"Division by zero\");\n  return a / b;\n}\n",
  assumptions: ["Callers pass finite numbers"],
};

const validExplanation = {
  whyStack: {
    what: "Adds a guard in divide() that throws when the divisor is zero.",
    why: "The user asked for division by zero to fail loudly instead of returning Infinity.",
    whyHere: "divide() in src/calc.ts is the single place that performs division.",
    whyNot: "Returning NaN was rejected because callers would not notice the failure.",
    whatBreaks: "Callers that relied on divide(x, 0) returning Infinity will now receive an Error.",
  },
  concepts: [{ id: "input-validation", name: "Input validation", prerequisiteIds: [] }],
  risks: [{ severity: "low", description: "Existing callers may not catch the new Error", mitigation: "Search for divide() calls" }],
  verification: [{ kind: "test", instruction: "Run the calculator tests and add a case for divide(1, 0)" }],
  uncertainty: [],
};

const block = {
  id: "block-calc",
  title: "Add zero-division guard",
  targetFile: "src/calc.ts",
  description: "Add zero-division guard to divide",
  dependsOn: [],
  estimatedComplexity: "small" as const,
};

// ── AnthropicProvider ─────────────────────────────────────────────────────────

describe("M7 - AnthropicProvider", () => {
  it("sends system, prompt, schema, effort, and refusal fallbacks, and reports token usage", async () => {
    const { client, calls } = fakeAnthropicClient(anthropicMessage());
    const provider = new AnthropicProvider({ apiKey: "test" }, client);
    const schema = { type: "object", properties: {}, additionalProperties: false };

    const response = await provider.generateText({ system: "sys", prompt: "hello", jsonSchema: schema });

    expect(response.text).toBe('{"ok":true}');
    expect(response.tokensUsed).toEqual({ prompt: 45, completion: 10, total: 55 });
    const params = calls[0];
    expect(params.model).toBe(DEFAULT_ANTHROPIC_MODEL);
    expect(params.system).toBe("sys");
    expect(params.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(params.fallbacks).toBe("default");
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(params.output_config).toEqual({ effort: "high", format: { type: "json_schema", schema } });
    expect(params).not.toHaveProperty("temperature");
  });

  it("uses the configured model", async () => {
    const { client, calls } = fakeAnthropicClient(anthropicMessage());
    const provider = new AnthropicProvider({ apiKey: "test", model: "claude-sonnet-5-5" }, client);
    await provider.generateText({ prompt: "x" });
    expect(calls[0].model).toBe("claude-sonnet-5-5");
    expect(provider.name).toBe("anthropic:claude-sonnet-5-5");
  });

  it("throws ProviderError on refusal", async () => {
    const { client } = fakeAnthropicClient(anthropicMessage({
      stop_reason: "refusal",
      stop_details: { type: "refusal", category: "cyber", explanation: "" },
      content: [],
    }));
    const provider = new AnthropicProvider({ apiKey: "test" }, client);
    await expect(provider.generateText({ prompt: "x" })).rejects.toThrow(/declined.*cyber/);
  });

  it("throws ProviderError on truncated output", async () => {
    const { client } = fakeAnthropicClient(anthropicMessage({ stop_reason: "max_tokens" }));
    const provider = new AnthropicProvider({ apiKey: "test" }, client);
    await expect(provider.generateText({ prompt: "x" })).rejects.toBeInstanceOf(ProviderError);
  });
});

// ── OpenRouterProvider ────────────────────────────────────────────────────────

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { fn, calls };
}

function completion(overrides: Record<string, unknown> = {}, message: Record<string, unknown> = {}) {
  return {
    model: "anthropic/claude-opus-5.5",
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: '{"ok":true}', ...message } }],
    usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 },
    ...overrides,
  };
}

describe("M7 - OpenRouterProvider", () => {
  it("posts an OpenAI-style request with strict JSON schema, privacy routing, and bearer auth", async () => {
    const { fn, calls } = fakeFetch(200, completion());
    const provider = new OpenRouterProvider({ apiKey: "sk-or-test" }, fn);
    const schema = { type: "object", properties: {}, additionalProperties: false };

    const response = await provider.generateText({ system: "sys", prompt: "hello", jsonSchema: schema });

    expect(response.text).toBe('{"ok":true}');
    expect(response.tokensUsed).toEqual({ prompt: 30, completion: 12, total: 42 });
    expect(calls[0].url).toBe(OPENROUTER_CHAT_URL);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer sk-or-test");
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(body.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "hello" }]);
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "coachela_output", strict: true, schema },
    });
    expect(body.provider).toEqual({ data_collection: "deny", require_parameters: true });
  });

  it("omits response_format and require_parameters for plain text requests", async () => {
    const { fn, calls } = fakeFetch(200, completion());
    await new OpenRouterProvider({ apiKey: "k", model: "openai/gpt-5.2" }, fn).generateText({ prompt: "x" });
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.model).toBe("openai/gpt-5.2");
    expect(body).not.toHaveProperty("response_format");
    expect(body.provider).toEqual({ data_collection: "deny" });
  });

  it("joins array-style content parts", async () => {
    const { fn } = fakeFetch(200, completion({}, { content: [{ type: "text", text: '{"a":' }, { type: "text", text: "1}" }] }));
    const response = await new OpenRouterProvider({ apiKey: "k" }, fn).generateText({ prompt: "x" });
    expect(response.text).toBe('{"a":1}');
  });

  it("raises HTTP errors with OpenRouter's message", async () => {
    const { fn } = fakeFetch(402, { error: { code: 402, message: "Insufficient credits" } });
    await expect(new OpenRouterProvider({ apiKey: "k" }, fn).generateText({ prompt: "x" }))
      .rejects.toThrow(/HTTP 402.*Insufficient credits/);
  });

  it("raises errors reported inside an HTTP 200 body", async () => {
    const topLevel = fakeFetch(200, { error: { code: 502, message: "Provider unavailable" } });
    await expect(new OpenRouterProvider({ apiKey: "k" }, topLevel.fn).generateText({ prompt: "x" }))
      .rejects.toThrow(/Provider unavailable/);

    const onChoice = fakeFetch(200, completion({ choices: [{ finish_reason: "error", error: { code: 500, message: "Upstream failed" }, message: { content: "partial" } }] }));
    await expect(new OpenRouterProvider({ apiKey: "k" }, onChoice.fn).generateText({ prompt: "x" }))
      .rejects.toThrow(/Upstream failed/);
  });

  it("raises on truncation, refusal, and content filtering", async () => {
    const cases = [
      completion({ choices: [{ finish_reason: "length", message: { content: "{" } }] }),
      completion({}, { content: null, refusal: "I can't help with that" }),
      completion({ choices: [{ finish_reason: "content_filter", message: { content: "" } }] }),
    ];
    for (const body of cases) {
      const { fn } = fakeFetch(200, body);
      await expect(new OpenRouterProvider({ apiKey: "k" }, fn).generateText({ prompt: "x" }))
        .rejects.toBeInstanceOf(ProviderError);
    }
  });

  it("raises on a non-JSON response and on network failure", async () => {
    const html = fakeFetch(503, "<html>Service Unavailable</html>");
    await expect(new OpenRouterProvider({ apiKey: "k" }, html.fn).generateText({ prompt: "x" }))
      .rejects.toThrow(/non-JSON response \(HTTP 503\)/);

    const offline = async () => { throw new TypeError("fetch failed"); };
    await expect(new OpenRouterProvider({ apiKey: "k" }, offline).generateText({ prompt: "x" }))
      .rejects.toThrow(/Could not reach OpenRouter: fetch failed/);
  });

  it("drives the full orchestrator pipeline", async () => {
    const responses = [validCode, validExplanation];
    const fn = async () => new Response(JSON.stringify(completion({}, { content: JSON.stringify(responses.shift()) })), { status: 200 });
    const engine = new OrchestratorEngine(
      undefined,
      async () => true,
      {
        applyPatch: async () => ({ applied: true, changeId: "c1", summary: "Applied" }),
        verifyPatch: async () => ({ passed: true, summary: "Tests passed" }),
      },
      new OpenRouterProvider({ apiKey: "k" }, fn)
    );
    const result = await engine.run({
      rawPrompt: "Make divide in calc throw on zero",
      workspaceContext: { workspaceId: "ws-m7", files: new Map([["src/calc.ts", "export function divide(a: number, b: number): number {\n  return a / b;\n}\n"]]) },
      budget: { maxTokens: 100_000, maxCalls: 20, timeoutMs: 60_000 },
    });
    expect(result.finalState).toBe("Complete");
    expect(result.patch!.newContent).toBe(validCode.newContent);
    expect(result.budget.usedTokens).toBe(84);
  });
});

// ── CodeAgent (live) ──────────────────────────────────────────────────────────

describe("M7 - CodeAgent with a live provider", () => {
  it("uses the model's file content and sends the full existing file", async () => {
    const provider = new ScriptedProvider([validCode]);
    const existing = "export function divide(a: number, b: number): number {\n  return a / b;\n}\n";
    const result = await new CodeAgent(provider).run(
      { block, userRequest: "Make divide throw on zero", existingContent: existing, conventions: ["ESM imports"] },
      ctx
    );

    expect(result.value!.newContent).toBe(validCode.newContent);
    expect(result.value!.assumptions).toEqual(validCode.assumptions);
    expect(result.trace.tokensUsed).toBe(150);
    expect(provider.requests[0].prompt).toContain(existing);
    expect(provider.requests[0].prompt).toContain("Make divide throw on zero");
    expect(provider.requests[0].jsonSchema).toBeDefined();
    expect(result.value!.diffPreview).toContain('+  if (b === 0) throw new Error("Division by zero");');
  });

  it("rejects output that does not match the patch schema", async () => {
    const provider = new ScriptedProvider([{ newContent: "" }]);
    await expect(new CodeAgent(provider).run({ block, conventions: [] }, ctx)).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects malformed JSON", async () => {
    const provider = new ScriptedProvider(["not json"]);
    await expect(new CodeAgent(provider).run({ block, conventions: [] }, ctx)).rejects.toThrow(/malformed JSON/);
  });
});

// ── ExplainabilityAgent (live) ────────────────────────────────────────────────

describe("M7 - ExplainabilityAgent with a live provider", () => {
  async function explain(provider: LLMProviderGateway, previousErrors?: string[]) {
    const intent = (await new IntentAgent().run(
      { rawPrompt: "Make divide throw on zero", activeFileUri: "src/calc.ts" },
      ctx
    )).value!;
    const patch = {
      blockId: block.id,
      targetFile: block.targetFile,
      newContent: validCode.newContent,
      diffPreview: "+  if (b === 0) throw new Error(\"Division by zero\");",
      assumptions: validCode.assumptions,
    };
    const contextPack = {
      relevantFiles: ["src/calc.ts"],
      detectedConventions: ["ESM imports"],
      risks: [],
      constraints: [],
      suggestedEntryPoints: ["src/calc.ts"],
    };
    return new ExplainabilityAgent(provider).run(
      { intent, block, patch, contextPack, taskId: "task-m7", previousErrors },
      ctx
    );
  }

  it("builds a validator-passing contract from the model's Why Stack", async () => {
    const provider = new ScriptedProvider([validExplanation]);
    const result = await explain(provider);
    const contract = result.value!;

    expect(contract.whyStack).toEqual(validExplanation.whyStack);
    expect(contract.concepts).toEqual(validExplanation.concepts);
    expect(contract.taskId).toBe("task-m7");
    expect(contract.evidence.some((e) => e.kind === "ast")).toBe(true);
    expect(new ContractValidator().validate(contract).isValid).toBe(true);
  });

  it("sends only the diff and context, never the full new file content", async () => {
    const provider = new ScriptedProvider([validExplanation]);
    await explain(provider);
    expect(provider.requests[0].prompt).toContain("<diff>");
    expect(provider.requests[0].prompt).not.toContain("return a / b;");
  });

  it("includes previous validator errors in the retry prompt", async () => {
    const provider = new ScriptedProvider([validExplanation]);
    await explain(provider, ["whyStack.why is too brief (< 10 chars)."]);
    expect(provider.requests[0].prompt).toContain("whyStack.why is too brief");
  });

  it("lowers confidence and records reasons when the model reports uncertainty", async () => {
    const provider = new ScriptedProvider([{ ...validExplanation, uncertainty: ["No callers of divide() were provided"] }]);
    const result = await explain(provider);
    expect(result.value!.confidence.level).toBe("medium");
    expect(result.uncertainty).toContain("No callers of divide() were provided");
  });
});

// ── Orchestrator with a live provider ─────────────────────────────────────────

describe("M7 - OrchestratorEngine with a live provider", () => {
  const workspaceContext = {
    workspaceId: "ws-m7",
    files: new Map([["src/calc.ts", "export function divide(a: number, b: number): number {\n  return a / b;\n}\n"]]),
  };
  const hooks = {
    applyPatch: async () => ({ applied: true, changeId: "c1", summary: "Applied" }),
    verifyPatch: async () => ({ passed: true, summary: "Tests passed" }),
  };

  it("completes, charges real token usage, and retries explanation with validator feedback", async () => {
    const vague = { ...validExplanation, whyStack: { ...validExplanation.whyStack, why: "bug fix" } };
    const provider = new ScriptedProvider([validCode, vague, validExplanation]);
    const engine = new OrchestratorEngine(undefined, async () => true, hooks, provider);

    const result = await engine.run({
      rawPrompt: "Make divide in calc throw on zero",
      workspaceContext,
      budget: { maxTokens: 100_000, maxCalls: 20, timeoutMs: 60_000 },
    });

    expect(result.finalState).toBe("Complete");
    expect(result.retryCount).toBe(1);
    expect(result.patch!.newContent).toBe(validCode.newContent);
    expect(result.budget.usedTokens).toBe(450);
    expect(provider.requests[2].prompt).toContain("rejected by the validator");
  });

  it("stops with NeedsAttention when the provider fails", async () => {
    const provider = new ScriptedProvider(["not json"]);
    const engine = new OrchestratorEngine(undefined, async () => true, hooks, provider);
    const result = await engine.run({ rawPrompt: "Make divide in calc throw on zero", workspaceContext });
    expect(result.finalState).toBe("NeedsAttention");
    expect(result.history.at(-1)?.metadata?.reason).toContain("malformed JSON");
  });
});

// ── Diff builder ──────────────────────────────────────────────────────────────

describe("M7 - buildUnifiedDiff", () => {
  it("shows unchanged, removed, and added lines across the whole file", () => {
    const diff = buildUnifiedDiff("a\nb\nc", "a\nB\nc\nd", "f.ts");
    expect(diff.split("\n")).toEqual([
      "--- a/f.ts",
      "+++ b/f.ts",
      "@@ -1,3 +1,4 @@",
      " a",
      "-b",
      "+B",
      " c",
      "+d",
    ]);
  });

  it("handles a new file", () => {
    expect(buildUnifiedDiff("", "x", "n.ts")).toContain("@@ -0,0 +1,1 @@\n+x");
  });
});
