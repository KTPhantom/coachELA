import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, type LLMProviderGateway, type LLMRequest, type LLMResponse } from "./provider.js";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

export interface AnthropicProviderOptions {
  apiKey: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

/**
 * Claude provider backed by the official Anthropic SDK.
 *
 * - Structured output: `jsonSchema` maps to `output_config.format`, so the
 *   model is constrained to return schema-valid JSON.
 * - Refusal fallbacks: server-side `fallbacks: "default"` re-runs a declined
 *   request on a suitable fallback model instead of failing the task.
 * - Streams internally (finalMessage) so long file rewrites don't hit HTTP timeouts.
 */
export class AnthropicProvider implements LLMProviderGateway {
  public readonly isLive = true;
  public readonly name: string;
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly effort: NonNullable<AnthropicProviderOptions["effort"]>;

  constructor(options: AnthropicProviderOptions, client?: Anthropic) {
    this.model = options.model?.trim() || DEFAULT_ANTHROPIC_MODEL;
    this.effort = options.effort ?? "high";
    this.name = `anthropic:${this.model}`;
    this.client = client ?? new Anthropic({ apiKey: options.apiKey });
  }

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    const message = await this.client.beta.messages
      .stream({
        model: this.model,
        max_tokens: req.maxTokens ?? 32_000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        ...(req.system ? { system: req.system } : {}),
        messages: [{ role: "user", content: req.prompt }],
        output_config: {
          effort: this.effort,
          ...(req.jsonSchema ? { format: { type: "json_schema" as const, schema: req.jsonSchema } } : {}),
        },
      })
      .finalMessage();

    if (message.stop_reason === "refusal") {
      const category = message.stop_details?.category ?? "unspecified";
      throw new ProviderError(`Model declined the request (category: ${category})`, this.name);
    }
    if (message.stop_reason === "max_tokens") {
      throw new ProviderError("Model output was truncated at max_tokens", this.name);
    }

    const text = message.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");
    if (!text.trim()) {
      throw new ProviderError("Model returned no text output", this.name);
    }

    const prompt = message.usage.input_tokens
      + (message.usage.cache_read_input_tokens ?? 0)
      + (message.usage.cache_creation_input_tokens ?? 0);
    const completion = message.usage.output_tokens;
    return {
      text,
      model: message.model,
      tokensUsed: { prompt, completion, total: prompt + completion },
    };
  }
}
