import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExplainabilityContract } from "@codedrona/contracts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const FIXTURES_DIR = path.resolve(__dirname, "../../fixtures");
export const TS_FIXTURE_DIR = path.join(FIXTURES_DIR, "ts-web-app");
export const PYTHON_FIXTURE_DIR = path.join(FIXTURES_DIR, "python-api");

export const sampleValidContract: ExplainabilityContract = {
  taskId: "task-001",
  blockId: "block-div-by-zero",
  change: {
    files: ["src/calculator.ts"],
    diffHash: "a1b2c3d4e5",
    summary: "Add zero-division guard to Calculator.divide",
  },
  whyStack: {
    what: "Throws an error if the divisor is zero instead of returning NaN or Infinity.",
    why: "Prevent corrupted arithmetic calculations from propagating through caller models.",
    whyHere: "Encapsulated directly inside Calculator.divide where division arithmetic occurs.",
    whyNot: "Could have returned null, but callers expect an invariant violation exception.",
    whatBreaks: "Callers that intentionally relied on JavaScript Infinity on zero divisor.",
  },
  concepts: [
    {
      id: "invariants",
      name: "Class Invariants & Defensive Programming",
      prerequisiteIds: ["basic-functions", "error-handling"],
    },
  ],
  assumptions: ["Division by zero is an illegal arithmetic state in this business domain."],
  evidence: [
    {
      kind: "ast",
      ref: "src/calculator.ts#L22-L24",
      claim: "Condition checks `if (b === 0)` before executing division.",
    },
    {
      kind: "test",
      ref: "src/calculator.test.ts#L10",
      claim: "Test verifies exception thrown with message 'Division by zero invariant violated'.",
    },
  ],
  risks: [
    {
      severity: "low",
      description: "Callers not wrapping divide calls in try/catch will crash on zero input.",
      mitigation: "Ensure API documentation and callers validate divisor or handle error.",
    },
  ],
  verification: [
    {
      kind: "test",
      instruction: "Run `pnpm test` in the ts-web-app directory to confirm divide test passes.",
    },
  ],
  confidence: {
    level: "high",
    reasons: ["Covered by isolated unit test and strict AST boundary check."],
  },
};
