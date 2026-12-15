import * as vscode from "vscode";
import {
  ProviderError,
  extractJsonObject,
  type LLMProviderGateway,
  type LLMRequest,
  type LLMResponse,
} from "@codedrona/agent-runtime";

/**
 * Model provider backed by the editor's Language Model API (`vscode.lm`),
 * e.g. models from a GitHub Copilot subscription, so no API key is needed
 * (06-guided-reveal-spec.md §14).
 *
 * `vscode.lm` cannot enforce structured output, so for JSON requests the
 * schema goes into the prompt, the first JSON object is extracted from the
 * reply, and an unparseable reply is retried once with the error. Agents
 * still validate every object with their own schemas.
 */
export class VSCodeLanguageModelProvider implements LLMProviderGateway {
  public readonly isLive = true;
  public readonly name: string;

  private constructor(private readonly model: vscode.LanguageModelChat) {
    this.name = `vscode-lm:${model.vendor}/${model.family}`;
  }

  /**
   * Picks an editor-provided model: the configured family when set, else the
   * first Copilot model, else any. Undefined when the editor offers none.
   */
  public static async create(family?: string): Promise<VSCodeLanguageModelProvider | undefined> {
    if (!vscode.lm?.selectChatModels) return undefined;
    const models = family ? await vscode.lm.selectChatModels({ family }) : await vscode.lm.selectChatModels();
    const model = models.find((m) => m.vendor === "copilot") ?? models[0];
    return model ? new VSCodeLanguageModelProvider(model) : undefined;
  }

  public async generateText(req: LLMRequest): Promise<LLMResponse> {
    const instructions = req.jsonSchema
      ? `${req.system ?? ""}\n\nReply with exactly one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(req.jsonSchema)}`
      : req.system;
    const first = await this.send(instructions, req.prompt);
    if (!req.jsonSchema) return first;

    const json = extractJsonObject(first.text);
    if (json !== undefined) return { ...first, text: json };

    // One retry with the reason (spec §14: "failures retry").
    const retry = await this.send(
      instructions,
      `${req.prompt}\n\nYour previous reply did not contain a valid JSON object. Reply with only the JSON object.`
    );
    const retried = extractJsonObject(retry.text);
    if (retried === undefined) throw new ProviderError("Model did not return a JSON object", this.name);
    return {
      text: retried,
      model: retry.model,
      tokensUsed: sumUsage(first.tokensUsed, retry.tokensUsed),
    };
  }

  private async send(system: string | undefined, prompt: string): Promise<LLMResponse> {
    // The API has no system role; instructions go first as a user message.
    const messages = [
      ...(system ? [vscode.LanguageModelChatMessage.User(system)] : []),
      vscode.LanguageModelChatMessage.User(prompt),
    ];
    let text = "";
    try {
      const response = await this.model.sendRequest(messages, {
        justification: "CoachELA generates, explains, and asks about code changes you requested.",
      });
      for await (const chunk of response.text) text += chunk;
    } catch (error) {
      if (error instanceof vscode.LanguageModelError) {
        throw new ProviderError(`${this.model.name}: ${error.message} (${error.code})`, this.name);
      }
      throw error;
    }
    if (!text.trim()) throw new ProviderError("Model returned an empty reply", this.name);

    // vscode.lm reports no usage; count tokens so the task budget still applies.
    const promptTokens = (await Promise.all(messages.map((m) => this.model.countTokens(m)))).reduce((a, b) => a + b, 0);
    const completion = await this.model.countTokens(text);
    return {
      text,
      model: this.model.id,
      tokensUsed: { prompt: promptTokens, completion, total: promptTokens + completion },
    };
  }
}

function sumUsage(a?: LLMResponse["tokensUsed"], b?: LLMResponse["tokensUsed"]): LLMResponse["tokensUsed"] {
  return {
    prompt: (a?.prompt ?? 0) + (b?.prompt ?? 0),
    completion: (a?.completion ?? 0) + (b?.completion ?? 0),
    total: (a?.total ?? 0) + (b?.total ?? 0),
  };
}
