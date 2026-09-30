import { describe, it, expect } from "vitest";
import { ASTParser } from "../packages/ast-engine/src/parser.js";
import { GraphBuilder } from "../packages/ast-engine/src/graph-builder.js";
import { DriftDetector } from "../packages/ast-engine/src/drift-detector.js";
import { LocalStoreRepository } from "../packages/knowledge-engine/src/store/repository.js";
import { sampleValidContract } from "../packages/test-fixtures/src/index.js";
import type { KnowledgeAnchor } from "@codedrona/contracts";

describe("M2 - ASTParser & Symbol Extraction", () => {
  const parser = new ASTParser();

  it("should extract classes, methods, and interfaces from TypeScript code", () => {
    const tsCode = `
export interface CalculationResult {
  operation: string;
  result: number;
}

export class Calculator {
  add(a: number, b: number): CalculationResult {
    return { operation: "add", result: a + b };
  }

  divide(a: number, b: number): CalculationResult {
    if (b === 0) throw new Error("Zero division");
    return { operation: "divide", result: a / b };
  }
}
`;
    const result = parser.parseFile("src/calculator.ts", tsCode);
    expect(result.language).toBe("typescript");
    expect(result.symbols.some((s) => s.name === "CalculationResult" && s.kind === "interface")).toBe(true);
    expect(result.symbols.some((s) => s.name === "Calculator" && s.kind === "class")).toBe(true);
    expect(result.symbols.some((s) => s.name === "add" && s.kind === "method")).toBe(true);
    expect(result.symbols.some((s) => s.name === "divide" && s.kind === "method")).toBe(true);
  });

  it("should extract classes, methods, and imports from Python code", () => {
    const pyCode = `
from typing import Dict, Optional

class UserService:
    def __init__(self) -> None:
        self.users = {}

    def register_user(self, user_id: str, email: str):
        return {"id": user_id, "email": email}
`;
    const result = parser.parseFile("app/service.py", pyCode);
    expect(result.language).toBe("python");
    expect(result.imports.some((i) => i.source === "typing")).toBe(true);
    expect(result.symbols.some((s) => s.name === "UserService" && s.kind === "class")).toBe(true);
    expect(result.symbols.some((s) => s.name === "register_user" && s.kind === "method")).toBe(true);
  });
});

describe("M2 - GraphBuilder", () => {
  it("should generate relational GraphNodes and GraphEdges", () => {
    const parser = new ASTParser();
    const builder = new GraphBuilder();

    const analysis = parser.parseFile("src/calculator.ts", `
import { helper } from "./utils.js";
export class Calculator {
  add(a: number, b: number) {
    helper();
    return a + b;
  }
}
`);
    const graph = builder.buildGraph([analysis]);

    expect(graph.nodes.some((n) => n.kind === "file" && n.id === "file:src/calculator.ts")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "symbol" && n.label === "Calculator")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "package" && n.label === "./utils.js")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "imports")).toBe(true);
    expect(graph.edges.some((e) => e.kind === "calls" && e.to.includes("helper"))).toBe(true);
  });
});

describe("M2 - DriftDetector & Anchor Resolution", () => {
  const detector = new DriftDetector();

  const anchor: KnowledgeAnchor = {
    id: "anc-calc-divide",
    workspaceId: "ws-test",
    blockId: "blk-1",
    source: {
      uri: "src/calculator.ts",
      symbol: "divide",
      start: { line: 8, character: 2 },
      end: { line: 8, character: 8 },
    },
    content: sampleValidContract,
    status: "active",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    version: 1,
  };

  it("should detect exact match when symbol is in same position", () => {
    const code = `
class Calculator {
  add() {}
  subtract() {}
  multiply() {}
  divide() {}
}
`;
    // Find line index for divide in this mock
    const lines = code.split("\n");
    const divLine = lines.findIndex((l) => l.includes("divide"));
    const updatedAnchor: KnowledgeAnchor = {
      ...anchor,
      source: { ...anchor.source, start: { line: divLine, character: 2 } },
    };

    const res = detector.resolveAnchor(updatedAnchor, code);
    expect(res.status).toBe("exact");
  });

  it("should detect shifted symbol when code is inserted above", () => {
    const originalCode = `
class Calculator {
  divide() {}
}
`;
    const modifiedCode = `
// Inserted comment 1
// Inserted comment 2
class Calculator {
  divide() {}
}
`;
    const res = detector.resolveAnchor(anchor, modifiedCode);
    expect(res.status).toBe("shifted");
  });

  it("should mark anchor stale when symbol is deleted", () => {
    const codeWithoutDivide = `
class Calculator {
  add() {}
}
`;
    const res = detector.resolveAnchor(anchor, codeWithoutDivide);
    expect(res.status).toBe("stale");
    if (res.status === "stale") {
      expect(res.reason).toContain("no longer found");
    }
  });
});

describe("M2 - LocalStoreRepository & Data Hygiene", () => {
  it("should persist anchors, export, and delete workspace data cleanly", () => {
    const repo = new LocalStoreRepository();
    const anchor: KnowledgeAnchor = {
      id: "anc-1",
      workspaceId: "ws-export",
      blockId: "blk-1",
      source: {
        uri: "src/index.ts",
        start: { line: 0, character: 0 },
        end: { line: 5, character: 0 },
      },
      content: sampleValidContract,
      status: "active",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };

    repo.saveAnchor(anchor);
    expect(repo.getAnchor("anc-1")).toBeDefined();

    // Export workspace data
    const exported = repo.exportWorkspaceData("ws-export");
    expect(exported.schemaVersion).toBe(1);
    expect(exported.workspaceId).toBe("ws-export");
    expect(exported.anchors).toHaveLength(1);

    // Delete workspace data
    repo.deleteWorkspaceData("ws-export");
    expect(repo.listAnchors("ws-export")).toHaveLength(0);

    // Re-import
    repo.importWorkspaceData(exported);
    expect(repo.getAnchor("anc-1")).toBeDefined();
  });
});
