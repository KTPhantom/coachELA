export interface LLMRequest {
  model?: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
}

export interface LLMResponse {
  text: string;
  tokensUsed?: {
    prompt: number;
    completion: number;
    total: number;
  };
}

export interface LLMProviderGateway {
  name: string;
  generateText(req: LLMRequest): Promise<LLMResponse>;
}

export class MockLLMProvider implements LLMProviderGateway {
  public name = "mock-provider";

  constructor(private cannedResponse: string = "Mock LLM output") {}

  public async generateText(_req: LLMRequest): Promise<LLMResponse> {
    return {
      text: this.cannedResponse,
      tokensUsed: { prompt: 10, completion: 20, total: 30 },
    };
  }
}
