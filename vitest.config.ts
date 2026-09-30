import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "tests/**/*.test.ts",
      "packages/test-fixtures/fixtures/**/*.test.ts",
    ],
    alias: {
      // Stub out the vscode module so extension-host code can be unit-tested
      // without a VS Code runtime. Only the parts under test (pure logic) are
      // exercised; lifecycle methods that call vscode APIs are not invoked.
      vscode: resolve(__dirname, "tests/__mocks__/vscode.ts"),
    },
  },
});
