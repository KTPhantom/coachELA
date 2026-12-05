import { ProviderError, type LLMProviderGateway, type LLMRequest, type LLMResponse } from "./provider.js";

export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
export const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-opus-5.5";

/** Requests longer than this are aborted (large file rewrites can take minutes). */
const REQUEST_TIMEOUT_MS = 10 * 60_000;

export interface OpenRouterProviderOptions {
  apiKey: string;
  /** OpenRouter model ID, e.g. "anthropic/claude-opus-5.5" or "openai/gpt-5.2". */
  model?: string;
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

interface OpenRouterError {
  code?: number | string;
  message?: string;
}

interface OpenRouterChoice {
  finish_reason?: string | null;
  error?: OpenRouterError;
  message?: {
    content?: string | Array<{ type?: string; text?: string }> | null;
    refusal?: string | null;
  };
}

interface OpenRouterCompletion {
  model?: string;
  error?: OpenRouterError;
  choices?: OpenRouterChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

/**
 * Provider for any model on OpenRouter, via its OpenAI-compatible
 * chat-completions API. Uses fetch, so it adds no dependency.
 *
 * - Structured output: `jsonSchema` maps to `response_format.json_schema`
 *   (strict), and `provider.require_parameters` keeps OpenRouter from routing
 *   to an endpoint that would silently ignore the schema.
 * - Privacy: `provider.data_collection: "deny"` restricts routing to endpoints
 *   that do not store or train on prompts.
 * - OpenRouter can report generation errors inside an HTTP 200 body; those
 *   are checked and raised as ProviderError.
 */
export class OpenRouterProvider implements LLMProviderGateway {
  public readonly isLive = true;
  public readonly name: string;
  private readonly model: string;

  constructor(
    private readonly options: OpenRouterProviderOptions,
    private readonly fetchFn: FetchFn = (url, init) => fetch(url, init)
  ) {
    this.model = options.model?.trim() || DEFAULT_OPENROUTER_MODEL;
    this.name = `openrouter:${this.model}`;
  }

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    const messages = [
      ...(req.system ? [{ role: "system", content: req.system }] : []),
      { role: "user", content: req.prompt },
    ];
    const body = {
      model: this.model,
      messages,
      max_completion_tokens: req.maxTokens ?? 32_000,
      ...(req.jsonSchema
        ? { response_format: { type: "json_schema", json_schema: { name: "coachela_output", strict: true, schema: req.jsonSchema } } }
        : {}),
      provider: {
        data_collection: "deny",
        ...(req.jsonSchema ? { require_parameters: true } : {}),
      },
    };

    let response: Response;
    try {
      response = await this.fetchFn(OPENROUTER_CHAT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ProviderError(`Could not reach OpenRouter: ${error instanceof Error ? error.message : String(error)}`, this.name);
    }

    let payload: OpenRouterCompletion;
    try {
      payload = (await response.json()) as OpenRouterCompletion;
    } catch {
      throw new ProviderError(`OpenRouter returned a non-JSON response (HTTP ${response.status})`, this.name);
    }

    const choice = payload.choices?.[0];
    const error = payload.error ?? choice?.error;
    if (!response.ok || error) {
      throw new ProviderError(
        `OpenRouter error (HTTP ${response.status}${error?.code !== undefined ? `, code ${error.code}` : ""}): ${error?.message ?? "no details"}`,
        this.name
      );
    }
    if (!choice) {
      throw new ProviderError("OpenRouter returned no choices", this.name);
    }
    if (choice.finish_reason === "length") {
      throw new ProviderError("Model output was truncated at max tokens", this.name);
    }
    if (choice.finish_reason === "content_filter" || choice.message?.refusal) {
      throw new ProviderError(`Model declined the request${choice.message?.refusal ? `: ${choice.message.refusal}` : ""}`, this.name);
    }

    const content = choice.message?.content;
    const text = typeof content === "string"
      ? content
      : (content ?? []).map((part) => (part.type === "text" ? part.text ?? "" : "")).join("");
    if (!text.trim()) {
      throw new ProviderError("Model returned no text output", this.name);
    }

    const prompt = payload.usage?.prompt_tokens ?? 0;
    const completion = payload.usage?.completion_tokens ?? 0;
    return {
      text,
      model: payload.model ?? this.model,
      tokensUsed: { prompt, completion, total: payload.usage?.total_tokens ?? prompt + completion },
    };
  }
}
