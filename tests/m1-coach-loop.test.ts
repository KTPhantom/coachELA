import { describe, it, expect } from "vitest";
import { TaskPlanner } from "../apps/vscode-extension/src/planner.js";
import { ContractValidator } from "../packages/explainability/src/validator.js";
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

describe("M1 - TaskPlanner & Safe Coach Loop", () => {
  const planner = new TaskPlanner();
  const validator = new ContractValidator();

  it("should decompose user prompt into a logical block plan with valid contract", async () => {
    const plan = await planner.planTask("Implement defensive zero-division guard", {
      activeFilePath: "src/calculator.ts",
      activeLanguageId: "typescript",
      openFiles: ["src/calculator.ts"],
    });

    expect(plan.taskId).toBeDefined();
    expect(plan.blocks).toHaveLength(1);

    const firstBlock = plan.blocks[0];
    expect(firstBlock.targetFile).toBe("src/calculator.ts");
    expect(firstBlock.status).toBe("ready");
    expect(firstBlock.diffPreview).toContain("executeCoachTask");

    // Validate generated ExplainabilityContract
    const validationReport = validator.validate(firstBlock.contract);
    expect(validationReport.isValid).toBe(true);
    expect(validationReport.errors).toHaveLength(0);

    // Verify all 5 Why Stack fields are present
    const stack = firstBlock.contract.whyStack;
    expect(stack.what.length).toBeGreaterThanOrEqual(10);
    expect(stack.why.length).toBeGreaterThanOrEqual(10);
    expect(stack.whyHere.length).toBeGreaterThanOrEqual(10);
    expect(stack.whyNot.length).toBeGreaterThanOrEqual(10);
    expect(stack.whatBreaks.length).toBeGreaterThanOrEqual(10);
  });
});

describe("M1 - SecretManager & Provider Settings", () => {
  it("should store, retrieve and identify configured providers", async () => {
    const mockStorage = new MockSecretStorage();
    const secrets = new SecretManager(mockStorage as any);

    expect(await secrets.getConfiguredProviders()).toHaveLength(0);

    await secrets.setApiKey("openai", "sk-test-key-12345");
    await secrets.setApiKey("anthropic", "sk-ant-test-key-67890");

    expect(await secrets.getApiKey("openai")).toBe("sk-test-key-12345");
    expect(await secrets.getApiKey("anthropic")).toBe("sk-ant-test-key-67890");

    const configured = await secrets.getConfiguredProviders();
    expect(configured).toContain("openai");
    expect(configured).toContain("anthropic");

    await secrets.deleteApiKey("openai");
    expect(await secrets.getApiKey("openai")).toBeUndefined();
    expect(await secrets.getConfiguredProviders()).toEqual(["anthropic"]);
  });
});
