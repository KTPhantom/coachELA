import { describe, it, expect, beforeEach } from "vitest";
import {
  GraphProjectionService,
  TestDiscoveryService,
  ASTParser,
  GraphBuilder,
} from "../packages/ast-engine/src/index.js";
import {
  AnchorManager,
  LearningStateEngine,
} from "../packages/knowledge-engine/src/index.js";
import {
  DebugWorkflowService,
  DiagnosticSeverity,
  type DiagnosticContext,
} from "../apps/vscode-extension/src/debug-workflow.js";
import { sampleValidContract } from "../packages/test-fixtures/src/index.js";
import type { GraphNode, GraphEdge } from "../packages/contracts/src/graph.js";

// ─────────────────────────────────────────────────────────────────────────────
// Shared fixtures
// ─────────────────────────────────────────────────────────────────────────────

function makeNode(
  id: string,
  kind: GraphNode["kind"],
  label: string,
  uri?: string
): GraphNode {
  return { id, kind, label, uri, metadata: {} };
}

function makeEdge(
  from: string,
  to: string,
  kind: GraphEdge["kind"]
): GraphEdge {
  return { from, to, kind, evidence: [] };
}

/** A small synthetic graph used across multiple suites. */
function buildSampleGraph(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [
    makeNode("file:src/auth.ts",       "file",    "src/auth.ts",      "src/auth.ts"),
    makeNode("file:src/user.ts",       "file",    "src/user.ts",      "src/user.ts"),
    makeNode("file:src/db.ts",         "file",    "src/db.ts",        "src/db.ts"),
    makeNode("symbol:src/auth.ts#login",  "symbol",  "login",  "src/auth.ts"),
    makeNode("symbol:src/auth.ts#logout", "symbol",  "logout", "src/auth.ts"),
    makeNode("symbol:src/user.ts#User",   "symbol",  "User",   "src/user.ts"),
    makeNode("pkg:bcrypt",             "package", "bcrypt"),
    makeNode("test:src/auth.test.ts",  "test",    "src/auth.test.ts", "src/auth.test.ts"),
  ];

  const edges: GraphEdge[] = [
    makeEdge("file:src/auth.ts",       "symbol:src/auth.ts#login",  "writes"),
    makeEdge("file:src/auth.ts",       "symbol:src/auth.ts#logout", "writes"),
    makeEdge("file:src/user.ts",       "symbol:src/user.ts#User",   "writes"),
    makeEdge("file:src/auth.ts",       "pkg:bcrypt",                "imports"),
    makeEdge("file:src/auth.ts",       "file:src/user.ts",          "imports"),
    makeEdge("file:src/user.ts",       "file:src/db.ts",            "reads"),
    makeEdge("test:src/auth.test.ts",  "file:src/auth.ts",          "tested-by"),
  ];

  return { nodes, edges };
}

// ─────────────────────────────────────────────────────────────────────────────
// Suite 1 — GraphProjectionService
// ─────────────────────────────────────────────────────────────────────────────

describe("M4 - GraphProjectionService", () => {
  const svc = new GraphProjectionService();
  let nodes: GraphNode[];
  let edges: GraphEdge[];

  beforeEach(() => {
    ({ nodes, edges } = buildSampleGraph());
  });

  it("should return all nodes/edges when no filter is applied", () => {
    const snap = svc.project(nodes, edges);
    expect(snap.totalNodes).toBe(nodes.length);
    expect(snap.totalEdges).toBe(edges.length);
  });

  it("should filter by node kind", () => {
    const snap = svc.project(nodes, edges, { kind: "file" });
    expect(snap.nodes.every((n) => n.kind === "file")).toBe(true);
    expect(snap.totalNodes).toBe(3);
    // Edges between non-file nodes are excluded
    snap.edges.forEach((e) => {
      const ids = new Set(snap.nodes.map((n) => n.id));
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    });
  });

  it("should filter by file fragment (case-insensitive)", () => {
    const snap = svc.project(nodes, edges, { file: "auth" });
    const labels = snap.nodes.map((n) => n.label);
    expect(labels.some((l) => l.includes("auth"))).toBe(true);
    // user.ts and db.ts should not appear unless reachable within default depth
    expect(snap.nodes.every((n) => !n.label.includes("db.ts"))).toBe(true);
  });

  it("should restrict depth via BFS expansion from seed nodes", () => {
    // Seed: only 'file' nodes matching 'auth' — depth 1 expands to direct neighbours
    const snap = svc.project(nodes, edges, { file: "auth", depth: 1 });
    // auth.ts + its immediate neighbours (login, logout, bcrypt, user.ts, auth.test.ts)
    expect(snap.totalNodes).toBeGreaterThan(1);
    // db.ts is 2 hops away via user.ts → should NOT appear at depth 1
    expect(snap.nodes.find((n) => n.label === "src/db.ts")).toBeUndefined();
  });

  it("should include db.ts at depth 2 (reachable via auth→user→db)", () => {
    const snap = svc.project(nodes, edges, { file: "auth", depth: 2 });
    expect(snap.nodes.find((n) => n.label === "src/db.ts")).toBeDefined();
  });

  it("should return neighbourhood of a node (1-hop)", () => {
    const nb = svc.getNeighborhood("file:src/auth.ts", nodes, edges);
    const ids = nb.nodes.map((n) => n.id);
    expect(ids).toContain("file:src/auth.ts");
    expect(ids).toContain("symbol:src/auth.ts#login");
    expect(ids).toContain("pkg:bcrypt");
    expect(ids).toContain("file:src/user.ts");
  });

  it("should return empty snapshot for unknown nodeId", () => {
    const nb = svc.getNeighborhood("nonexistent:xyz", nodes, edges);
    expect(nb.nodes).toHaveLength(0);
    expect(nb.edges).toHaveLength(0);
  });

  it("should trace a path between two connected nodes", () => {
    const trace = svc.tracePath("file:src/auth.ts", "file:src/db.ts", nodes, edges);
    expect(trace.found).toBe(true);
    expect(trace.path[0]).toBe("file:src/auth.ts");
    expect(trace.path[trace.path.length - 1]).toBe("file:src/db.ts");
    expect(trace.path.length).toBeGreaterThanOrEqual(3); // auth→user→db
  });

  it("should return found=false for disconnected nodes", () => {
    const trace = svc.tracePath("pkg:bcrypt", "file:src/db.ts", nodes, edges);
    // bcrypt is a leaf package node with no outgoing edges
    expect(trace.found).toBe(false);
  });

  it("should find nodes by file fragment", () => {
    const found = svc.findNodesByFile("user", nodes);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((n) => n.label.includes("user") || (n.uri ?? "").includes("user"))).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 2 — GraphBuilder + ASTParser integration
// ─────────────────────────────────────────────────────────────────────────────

describe("M4 - GraphBuilder from ASTParser", () => {
  const parser = new ASTParser();
  const builder = new GraphBuilder();
  const svc = new GraphProjectionService();

  const sampleTS = `
import { hash } from "bcrypt";
import { User } from "./user.js";

export class AuthService {
  async login(email: string, password: string) {
    const user = User.find(email);
    return hash(password, 10);
  }
}
`.trim();

  it("should build a graph from parsed TypeScript and project it", () => {
    const analysis = parser.parseFile("src/auth.ts", sampleTS);
    expect(analysis.symbols.length).toBeGreaterThan(0);
    expect(analysis.imports.length).toBe(2);

    const { nodes, edges } = builder.buildGraph([analysis]);
    expect(nodes.some((n) => n.kind === "file")).toBe(true);
    expect(nodes.some((n) => n.kind === "symbol")).toBe(true);
    expect(nodes.some((n) => n.kind === "package")).toBe(true);

    const snap = svc.project(nodes, edges, { kind: "symbol" });
    expect(snap.totalNodes).toBeGreaterThan(0);
    expect(snap.nodes.every((n) => n.kind === "symbol")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 3 — TestDiscoveryService
// ─────────────────────────────────────────────────────────────────────────────

describe("M4 - TestDiscoveryService", () => {
  const svc = new TestDiscoveryService();

  it("should recognise test file patterns", () => {
    expect(svc.isTestFile("src/auth.test.ts")).toBe(true);
    expect(svc.isTestFile("src/auth.spec.ts")).toBe(true);
    expect(svc.isTestFile("tests/test_service.py")).toBe(true);
    expect(svc.isTestFile("src/service_test.py")).toBe(true);
    expect(svc.isTestFile("src/auth.ts")).toBe(false);
    expect(svc.isTestFile("src/service.py")).toBe(false);
  });

  it("should extract test names from vitest/jest content", () => {
    const content = `
      describe("Auth", () => {
        it("should login successfully", () => {});
        it("should reject invalid password", () => {});
        test("handles empty email", () => {});
      });
    `;
    const names = svc.extractTestNames("auth.test.ts", content);
    expect(names).toContain("should login successfully");
    expect(names).toContain("should reject invalid password");
    expect(names).toContain("handles empty email");
  });

  it("should extract test names from pytest content", () => {
    const content = `
def test_login_valid():
    pass

def test_login_invalid_password():
    pass
    `;
    const names = svc.extractTestNames("test_auth.py", content);
    expect(names).toContain("test_login_valid");
    expect(names).toContain("test_login_invalid_password");
  });

  it("should discover test files from a file map", () => {
    const files = new Map([
      ["src/auth.ts", "export class AuthService {}"],
      ["src/auth.test.ts", `it("logs in", () => {})`],
      ["tests/test_service.py", "def test_register(): pass"],
    ]);
    const discovered = svc.discoverTestFiles(files);
    expect(discovered.length).toBe(2);
    expect(discovered.some((f) => f.uri === "src/auth.test.ts")).toBe(true);
    expect(discovered.some((f) => f.uri === "tests/test_service.py")).toBe(true);
  });

  it("should infer vitest framework for .test.ts files using vitest imports", () => {
    const files = new Map([
      ["src/calc.test.ts", `import { describe } from "vitest"; it("works", () => {})`],
    ]);
    const [f] = svc.discoverTestFiles(files);
    expect(f.framework).toBe("vitest");
  });

  it("should infer pytest framework for .py files with pytest import", () => {
    const files = new Map([
      ["tests/test_calc.py", "import pytest\ndef test_add(): pass"],
    ]);
    const [f] = svc.discoverTestFiles(files);
    expect(f.framework).toBe("pytest");
  });

  it("should link test files to anchors by file base name", () => {
    const learningEngine = new LearningStateEngine();
    const anchorManager = new AnchorManager(undefined, learningEngine);

    // Create anchor for calculator.ts
    anchorManager.createAnchor({
      id: "anchor-calc",
      workspaceId: "ws",
      blockId: sampleValidContract.blockId,
      source: {
        uri: "src/calculator.ts",
        start: { line: 0, character: 0 },
        end: { line: 10, character: 0 },
        symbol: "divide",
      },
      content: sampleValidContract,
    });

    const testFiles = [
      {
        uri: "src/calculator.test.ts",
        framework: "vitest" as const,
        testNames: ["divide should throw on zero", "divide valid inputs"],
      },
      {
        uri: "src/auth.test.ts",
        framework: "vitest" as const,
        testNames: ["login succeeds"],
      },
    ];

    const anchors = anchorManager.listAnchors();
    const links = svc.linkTestsToAnchors(anchors, testFiles);

    expect(links.length).toBe(1);
    expect(links[0].anchorId).toBe("anchor-calc");
    expect(links[0].matchedTests[0].uri).toBe("src/calculator.test.ts");
    expect(links[0].evidenceRefs[0].kind).toBe("test");
    expect(links[0].evidenceRefs[0].ref).toBe("src/calculator.test.ts");
  });

  it("should link test files to anchors by symbol name", () => {
    const learningEngine = new LearningStateEngine();
    const anchorManager = new AnchorManager(undefined, learningEngine);

    anchorManager.createAnchor({
      id: "anchor-login",
      workspaceId: "ws",
      blockId: "block-login",
      source: {
        uri: "src/auth.ts",
        start: { line: 0, character: 0 },
        end: { line: 5, character: 0 },
        symbol: "login",
      },
      content: {
        ...sampleValidContract,
        blockId: "block-login",
        change: { ...sampleValidContract.change, files: ["src/auth.ts"] },
      },
    });

    const testFiles = [
      {
        uri: "tests/general.test.ts",
        framework: "vitest" as const,
        // Test name contains "login" — should match by symbol
        testNames: ["login should return token on valid credentials"],
      },
    ];

    const anchors = anchorManager.listAnchors();
    const links = svc.linkTestsToAnchors(anchors, testFiles);

    expect(links.length).toBe(1);
    expect(links[0].anchorSymbol).toBe("login");
  });

  it("should not produce duplicates when merging evidence", () => {
    const learningEngine = new LearningStateEngine();
    const anchorManager = new AnchorManager(undefined, learningEngine);

    anchorManager.createAnchor({
      id: "anchor-merge",
      workspaceId: "ws",
      blockId: sampleValidContract.blockId,
      source: { uri: "src/calculator.ts", start: { line: 0, character: 0 }, end: { line: 1, character: 0 } },
      content: sampleValidContract,
    });

    const anchor = anchorManager.getAnchor("anchor-merge")!;
    const existingCount = anchor.content.evidence.length;

    const newRefs = [
      { kind: "test" as const, ref: "src/calculator.test.ts", claim: "Test coverage" },
      // duplicate ref — should be deduped
      { kind: "test" as const, ref: anchor.content.evidence[0].ref, claim: "Duplicate" },
    ];

    const merged = svc.mergeEvidence(anchor, newRefs);
    expect(merged.length).toBe(existingCount + 1); // only the new unique ref added
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 4 — DebugWorkflowService
// ─────────────────────────────────────────────────────────────────────────────

describe("M4 - DebugWorkflowService", () => {
  let anchorManager: AnchorManager;
  let debugSvc: DebugWorkflowService;
  let nodes: GraphNode[];
  let edges: GraphEdge[];

  beforeEach(() => {
    const learningEngine = new LearningStateEngine();
    anchorManager = new AnchorManager(undefined, learningEngine);
    debugSvc = new DebugWorkflowService(anchorManager);
    ({ nodes, edges } = buildSampleGraph());
  });

  const errCtx = (message: string, fileUri = "src/auth.ts"): DiagnosticContext => ({
    message,
    fileUri,
    line: 5,
    source: "ts",
    severity: DiagnosticSeverity.Error,
  });

  it("should return a fallback hypothesis when no anchors are present", () => {
    const analysis = debugSvc.analyse(errCtx("Cannot read property 'id' of undefined"), nodes, edges);
    expect(analysis.hypotheses.length).toBeGreaterThan(0);
    // With no anchors the fallback is generated
    expect(analysis.hypotheses[0].confidence).toBe("low");
  });

  it("should find related graph nodes for the error file", () => {
    const analysis = debugSvc.analyse(errCtx("Type error in login"), nodes, edges);
    expect(analysis.relatedNodes.length).toBeGreaterThan(0);
    // auth.ts and its neighbours should appear
    const ids = analysis.relatedNodes;
    expect(ids.some((id) => id.includes("auth"))).toBe(true);
  });

  it("should generate a risk hypothesis when an anchor risk matches the error message", () => {
    // sampleValidContract has a risk: "Callers not wrapping divide calls in try/catch will crash on zero input"
    anchorManager.createAnchor({
      id: "anchor-div",
      workspaceId: "ws",
      blockId: sampleValidContract.blockId,
      source: { uri: "src/auth.ts", start: { line: 0, character: 0 }, end: { line: 5, character: 0 } },
      content: sampleValidContract,
    });

    // Error message overlaps with risk description keywords
    const ctx = errCtx("callers crash on zero divisor input in divide");
    const analysis = debugSvc.analyse(ctx, nodes, edges);

    const riskHyp = analysis.hypotheses.find((h) => h.description.includes("Risk from anchor"));
    expect(riskHyp).toBeDefined();
    expect(riskHyp!.relatedAnchorIds).toContain("anchor-div");
  });

  it("should generate a whatBreaks hypothesis when error overlaps anchor whatBreaks field", () => {
    anchorManager.createAnchor({
      id: "anchor-break",
      workspaceId: "ws",
      blockId: sampleValidContract.blockId,
      source: { uri: "src/auth.ts", start: { line: 0, character: 0 }, end: { line: 5, character: 0 } },
      content: sampleValidContract,
    });

    // sampleValidContract.whyStack.whatBreaks:
    // "Callers that intentionally relied on JavaScript Infinity on zero divisor."
    const ctx = errCtx("Infinity returned from divisor calculation — callers rely on zero");
    const analysis = debugSvc.analyse(ctx, nodes, edges);

    const breakHyp = analysis.hypotheses.find((h) => h.description.includes("Known failure mode"));
    expect(breakHyp).toBeDefined();
    expect(breakHyp!.confidence).toBe("high");
  });

  it("should rank misconception hypothesis above generic graph hypothesis", () => {
    anchorManager.createAnchor({
      id: "anchor-rank",
      workspaceId: "ws",
      blockId: sampleValidContract.blockId,
      source: { uri: "src/auth.ts", start: { line: 0, character: 0 }, end: { line: 5, character: 0 } },
      content: {
        ...sampleValidContract,
        risks: [
          { severity: "high", description: "Authentication bypass on null session token", mitigation: "Validate session before use" },
        ],
        whyStack: {
          ...sampleValidContract.whyStack,
          whatBreaks: "Session token null causes bypass of auth guard",
        },
      },
    });

    const ctx = errCtx("session token null bypass authentication");
    const analysis = debugSvc.analyse(ctx, nodes, edges);

    expect(analysis.hypotheses.length).toBeGreaterThan(0);
    // Rank 1 should be the high-severity risk or whatBreaks match
    expect(["high", "medium"]).toContain(analysis.hypotheses[0].confidence);
  });

  it("should deduplicate identical hypothesis descriptions", () => {
    // Two anchors in the same file with identical risk descriptions
    const sharedContent = {
      ...sampleValidContract,
      risks: [{ severity: "high" as const, description: "identical risk description for dedup test" }],
    };
    anchorManager.createAnchor({
      id: "anchor-dup-1",
      workspaceId: "ws",
      blockId: "block-dup-1",
      source: { uri: "src/auth.ts", start: { line: 0, character: 0 }, end: { line: 3, character: 0 } },
      content: { ...sharedContent, blockId: "block-dup-1", change: { ...sharedContent.change, files: ["src/auth.ts"] } },
    });
    anchorManager.createAnchor({
      id: "anchor-dup-2",
      workspaceId: "ws",
      blockId: "block-dup-2",
      source: { uri: "src/auth.ts", start: { line: 4, character: 0 }, end: { line: 7, character: 0 } },
      content: { ...sharedContent, blockId: "block-dup-2", change: { ...sharedContent.change, files: ["src/auth.ts"] } },
    });

    const ctx = errCtx("identical risk description for dedup");
    const analysis = debugSvc.analyse(ctx, nodes, edges);

    // Descriptions should be unique
    const descriptions = analysis.hypotheses.map((h) => h.description.slice(0, 60));
    const unique = new Set(descriptions);
    expect(unique.size).toBe(descriptions.length);
  });

  it("should produce hypotheses ranked sequentially starting from 1", () => {
    const analysis = debugSvc.analyse(errCtx("any error"), nodes, edges);
    analysis.hypotheses.forEach((h, i) => {
      expect(h.rank).toBe(i + 1);
    });
  });
});
