import { describe, it, expect } from "vitest";
import { SecretManager } from "../apps/vscode-extension/src/secrets.js";

// Mock SecretStorage
class MockSecretStorage {
  private storeMap = new Map<string, string>();

  async get(key: string): Promise<string | undefined> {
    return this.storeMap.get(key);
  }

  async store(key: string, value: string): Promise<void> {
    this.storeMap.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.storeMap.delete(key);
  }

  onDidChange = () => ({ dispose: () => {} });
}

describe("M1 - SecretManager & Provider Settings", () => {
  it("should store, retrieve and identify configured providers", async () => {
    const mockStorage = new MockSecretStorage();
    const secrets = new SecretManager(mockStorage as any);

    expect(await secrets.getConfiguredProviders()).toHaveLength(0);

    await secrets.setApiKey("openrouter", "sk-or-test-key-12345");
    await secrets.setApiKey("anthropic", "sk-ant-test-key-67890");

    expect(await secrets.getApiKey("openrouter")).toBe("sk-or-test-key-12345");
    expect(await secrets.getApiKey("anthropic")).toBe("sk-ant-test-key-67890");

    const configured = await secrets.getConfiguredProviders();
    expect(configured).toContain("openrouter");
    expect(configured).toContain("anthropic");

    await secrets.deleteApiKey("openrouter");
    expect(await secrets.getApiKey("openrouter")).toBeUndefined();
    expect(await secrets.getConfiguredProviders()).toEqual(["anthropic"]);
  });
});
