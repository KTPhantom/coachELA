import type * as vscode from "vscode";

export class SecretManager {
  private static readonly KEY_PREFIX = "coachela.provider.";

  constructor(private readonly secretStorage: vscode.SecretStorage) {}

  public async setApiKey(provider: string, key: string): Promise<void> {
    await this.secretStorage.store(`${SecretManager.KEY_PREFIX}${provider.toLowerCase()}`, key.trim());
  }

  public async getApiKey(provider: string): Promise<string | undefined> {
    return this.secretStorage.get(`${SecretManager.KEY_PREFIX}${provider.toLowerCase()}`);
  }

  public async deleteApiKey(provider: string): Promise<void> {
    await this.secretStorage.delete(`${SecretManager.KEY_PREFIX}${provider.toLowerCase()}`);
  }

  /** Providers CoachELA can use that have a stored key. */
  public async getConfiguredProviders(): Promise<string[]> {
    const known = ["anthropic", "openrouter"];
    const keys = await Promise.all(known.map((p) => this.getApiKey(p)));
    return known.filter((_, i) => Boolean(keys[i]));
  }
}
