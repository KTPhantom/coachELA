export interface LLMRequest {
  /** Stable instructions for the model (sent as the system prompt). */
  system?: string;
  prompt: string;
  maxTokens?: number;
  /**
   * When set, the provider must return a single JSON object matching this
   * JSON Schema in `LLMResponse.text`. Callers still validate the result.
   */
  jsonSchema?: Record<string, unknown>;
}

export interface LLMResponse {
  text: string;
  model?: string;
  tokensUsed?: {
    prompt: number;
    completion: number;
    total: number;
  };
}

export interface LLMProviderGateway {
  name: string;
  /** True for providers that call a real model; false for deterministic offline stubs. */
  readonly isLive: boolean;
  generateText(req: LLMRequest): Promise<LLMResponse>;
}

/** Thrown when a provider returns no usable output (refusal, truncation, bad JSON). */
export class ProviderError extends Error {
  constructor(message: string, public readonly provider: string) {
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * Offline provider used when no real model is configured, and in tests.
 * Returns a canned response; agents fall back to deterministic templates.
 */
export class MockLLMProvider implements LLMProviderGateway {
  public name = "mock-provider";
  public readonly isLive = false;

  constructor(private cannedResponse: string = "Mock LLM output") {}

  public async generateText(_req: LLMRequest): Promise<LLMResponse> {
    return {
      text: this.cannedResponse,
      model: this.name,
      tokensUsed: { prompt: 10, completion: 20, total: 30 },
    };
  }
}

/** Parses a provider's JSON text, raising ProviderError on malformed output. */
export function parseJsonResponse(response: LLMResponse, providerName: string): unknown {
  try {
    return JSON.parse(response.text);
  } catch {
    throw new ProviderError("Model returned malformed JSON", providerName);
  }
}
