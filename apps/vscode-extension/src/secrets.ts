import type * as vscode from "vscode";

export class SecretManager {
  private static readonly KEY_PREFIX = "coachela.provider.";

  constructor(private readonly secretStorage: vscode.SecretStorage) {}

  public async setApiKey(provider: string, key: string): Promise<void> {
    await this.secretStorage.store(`${SecretManager.KEY_PREFIX}${provider.toLowerCase()}`, key.trim());
  }

  public async getApiKey(provider: string): Promise<string | undefined> {
    return await this.secretStorage.get(`${SecretManager.KEY_PREFIX}${provider.toLowerCase()}`);
  }

  public async deleteApiKey(provider: string): Promise<void> {
    await this.secretStorage.delete(`${SecretManager.KEY_PREFIX}${provider.toLowerCase()}`);
  }

  public async getConfiguredProviders(): Promise<string[]> {
    const known = ["anthropic", "openrouter", "openai", "gemini", "local"];
    const configured: string[] = [];
    for (const p of known) {
      const key = await this.getApiKey(p);
      if (key && key.length > 0) {
        configured.push(p);
      }
    }
    return configured;
  }
}
