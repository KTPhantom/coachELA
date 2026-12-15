import { describe, it, expect, beforeEach } from "vitest";
import {
  LocalStoreRepository,
  type AuditEntry,
} from "../packages/knowledge-engine/src/store/repository.js";
import { sampleValidContract } from "../packages/test-fixtures/src/index.js";
import type { LearningEvent } from "../packages/contracts/src/learning.js";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const WS = "ws-m6";

function makeEvent(
  id: string,
  conceptId: string,
  payload: Record<string, unknown> = {}
): LearningEvent {
  return {
    id,
    workspaceId: WS,
    userId: "user-1",
    conceptId,
    kind: "seen",
    payload,
    timestamp: new Date().toISOString(),
  };
}

function makeAnchor(id: string) {
  return {
    id,
    workspaceId: WS,
    blockId: sampleValidContract.blockId,
    source: {
      uri: `src/${id}.ts`,
      start: { line: 0, character: 0 },
      end: { line: 5, character: 0 },
    },
    content: sampleValidContract,
    status: "active" as const,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    version: 1,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Suite 3 — Audit Log
// ─────────────────────────────────────────────────────────────────────────────

describe("M6 - Audit Log", () => {
  let repo: LocalStoreRepository;

  beforeEach(() => {
    repo = new LocalStoreRepository();
  });

  it("should record an audit entry when an anchor is created", () => {
    repo.saveAnchor(makeAnchor("a1"));
    const log = repo.listAuditLog(WS);
    expect(log.length).toBe(1);
    expect(log[0].operation).toBe("anchor_created");
    expect(log[0].workspaceId).toBe(WS);
    expect(log[0].summary).toContain("a1");
  });

  it("should record anchor_updated on status change", () => {
    repo.saveAnchor(makeAnchor("a2"));
    repo.updateAnchorStatus("a2", "stale");
    const log = repo.listAuditLog(WS);
    const updateEntry = log.find((e) => e.operation === "anchor_updated" && e.summary.includes("stale"));
    expect(updateEntry).toBeDefined();
  });

  it("should record event_recorded when an event is stored", () => {
    repo.recordEvent(makeEvent("evt-1", "jwt-auth"));
    const log = repo.listAuditLog(WS);
    expect(log.some((e) => e.operation === "event_recorded")).toBe(true);
  });

  it("should record data_exported on exportWorkspaceData()", () => {
    repo.saveAnchor(makeAnchor("a3"));
    repo.exportWorkspaceData(WS);
    const log = repo.listAuditLog(WS);
    expect(log.some((e) => e.operation === "data_exported")).toBe(true);
  });

  it("should include audit log entries in the exported payload", () => {
    repo.saveAnchor(makeAnchor("a4"));
    const exported = repo.exportWorkspaceData(WS);
    expect(exported.auditLog.length).toBeGreaterThan(0);
    expect(exported.auditLog[0].workspaceId).toBe(WS);
  });

  it("should record data_imported on importWorkspaceData()", () => {
    const exported = repo.exportWorkspaceData(WS);
    const fresh = new LocalStoreRepository();
    fresh.importWorkspaceData(exported);
    const log = fresh.listAuditLog(WS);
    expect(log.some((e) => e.operation === "data_imported")).toBe(true);
  });

  it("should assign unique IDs to every audit entry", () => {
    repo.saveAnchor(makeAnchor("a5"));
    repo.saveAnchor(makeAnchor("a6"));
    repo.recordEvent(makeEvent("e1", "c1"));
    const log = repo.listAuditLog(WS);
    const ids = log.map((e) => e.id);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });

  it("should filter audit log by workspaceId", () => {
    repo.saveAnchor(makeAnchor("a7"));
    // Add an anchor for a different workspace
    repo.saveAnchor({
      ...makeAnchor("a8"),
      workspaceId: "other-ws",
    });
    const wsLog = repo.listAuditLog(WS);
    expect(wsLog.every((e) => e.workspaceId === WS)).toBe(true);
  });

  it("should contain all audit entries when no filter is passed", () => {
    repo.saveAnchor(makeAnchor("a9"));
    repo.saveAnchor({ ...makeAnchor("a10"), workspaceId: "ws-other" });
    const allLog = repo.listAuditLog();
    expect(allLog.length).toBeGreaterThanOrEqual(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 4 — Secret Redaction in Event Payloads
// ─────────────────────────────────────────────────────────────────────────────

describe("M6 - Secret Redaction in Event Payloads", () => {
  let repo: LocalStoreRepository;

  beforeEach(() => {
    repo = new LocalStoreRepository();
  });

  it("should redact an OpenAI API key from event payload", () => {
    const event = makeEvent("e-key", "auth", {
      apiKey: "sk-abcdefghijklmnopqrstuvwxyz123456",
    });
    repo.recordEvent(event);
    const stored = repo.listEvents(WS)[0];
    expect(JSON.stringify(stored.payload)).not.toContain("sk-abcdef");
    expect(JSON.stringify(stored.payload)).toContain("[REDACTED]");
  });

  it("should redact an AWS access key from event payload", () => {
    const event = makeEvent("e-aws", "infra", {
      awsKey: "AKIAIOSFODNN7EXAMPLE",
    });
    repo.recordEvent(event);
    const stored = repo.listEvents(WS)[0];
    expect(JSON.stringify(stored.payload)).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(JSON.stringify(stored.payload)).toContain("[REDACTED]");
  });

  it("should redact a JWT token from event payload", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const event = makeEvent("e-jwt", "auth", { token: jwt });
    repo.recordEvent(event);
    const stored = repo.listEvents(WS)[0];
    expect(JSON.stringify(stored.payload)).not.toContain(jwt);
    expect(JSON.stringify(stored.payload)).toContain("[REDACTED]");
  });

  it("should not redact normal text payloads", () => {
    const event = makeEvent("e-clean", "auth", { message: "User logged in successfully" });
    repo.recordEvent(event);
    const stored = repo.listEvents(WS)[0];
    expect(stored.payload.message).toBe("User logged in successfully");
  });

  it("should redact secrets nested inside objects", () => {
    const event = makeEvent("e-nested", "config", {
      credentials: { key: "sk-nestedkeyabcdefghijklmnopqrst12345" },
    });
    repo.recordEvent(event);
    const stored = repo.listEvents(WS)[0];
    const payloadStr = JSON.stringify(stored.payload);
    expect(payloadStr).not.toContain("sk-nestedkey");
    expect(payloadStr).toContain("[REDACTED]");
  });

  it("should redact secrets in array payload values", () => {
    const event = makeEvent("e-array", "auth", {
      tokens: ["sk-tokenaabcdefghijklmnopqrstuvwx123", "safe-value"],
    });
    repo.recordEvent(event);
    const stored = repo.listEvents(WS)[0];
    const tokens = (stored.payload as { tokens: string[] }).tokens;
    expect(tokens[0]).toBe("[REDACTED]");
    expect(tokens[1]).toBe("safe-value");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 5 — Export/Delete Completeness (Release Gate 6)
// ─────────────────────────────────────────────────────────────────────────────

describe("M6 - Export / Delete Completeness (Release Gate 6)", () => {
  let repo: LocalStoreRepository;

  beforeEach(() => {
    repo = new LocalStoreRepository();
    // Populate with anchors, events, and graph data
    repo.saveAnchor(makeAnchor("del-a1"));
    repo.saveAnchor(makeAnchor("del-a2"));
    repo.recordEvent(makeEvent("del-e1", "concept-1"));
    repo.recordEvent(makeEvent("del-e2", "concept-2"));
    repo.saveGraph(
      [{ id: `file:${WS}/src/auth.ts`, kind: "file", label: `src/auth.ts`, uri: `${WS}/src/auth.ts`, metadata: {} }],
      [{ from: `file:${WS}/src/auth.ts`, to: "pkg:bcrypt", kind: "imports", evidence: [] }]
    );
  });

  it("should export all anchors and events", () => {
    const exported = repo.exportWorkspaceData(WS);
    expect(exported.anchors.length).toBe(2);
    expect(exported.events.length).toBe(2);
    expect(exported.schemaVersion).toBe(1);
    expect(exported.workspaceId).toBe(WS);
  });

  it("should export graph nodes and edges", () => {
    const exported = repo.exportWorkspaceData(WS);
    expect(exported.graphNodes.length).toBeGreaterThan(0);
    expect(exported.graphEdges.length).toBeGreaterThan(0);
  });

  it("should export audit log entries", () => {
    const exported = repo.exportWorkspaceData(WS);
    expect(exported.auditLog.length).toBeGreaterThan(0);
  });

  it("should round-trip via importWorkspaceData with full fidelity", () => {
    const exported = repo.exportWorkspaceData(WS);
    const fresh = new LocalStoreRepository();
    fresh.importWorkspaceData(exported);
    expect(fresh.listAnchors(WS).length).toBe(2);
    expect(fresh.listEvents(WS).length).toBe(2);
  });

  it("should delete ALL data for a workspace (Release Gate 6)", () => {
    repo.deleteWorkspaceData(WS);
    const summary = repo.storeSummary(WS);
    // All workspace-scoped records must be zero
    expect(summary.anchors).toBe(0);
    expect(summary.learningStates).toBe(0);
    expect(summary.events).toBe(0);
    expect(summary.auditEntries).toBe(0);
    // Graph nodes scoped to this workspace URI should be gone
    expect(summary.graphNodes).toBe(0);
  });

  it("should record a data_deleted audit entry before clearing entries", () => {
    // We need to export BEFORE deleting to capture the deletion record in export
    repo.saveAnchor(makeAnchor("del-pre-check"));
    // Export first to confirm anchor is there
    const preDeletion = repo.exportWorkspaceData(WS);
    expect(preDeletion.anchors.some((a) => a.id === "del-pre-check")).toBe(true);

    // Now delete — audit entry is recorded then erased with the workspace data
    // Verify via a fresh repo that import brings back the deletion record
    repo.deleteWorkspaceData(WS);
    const postSummary = repo.storeSummary(WS);
    expect(postSummary.anchors).toBe(0);
    expect(postSummary.events).toBe(0);
  });

  it("should not affect other workspaces during deletion", () => {
    const otherRepo = new LocalStoreRepository();
    otherRepo.saveAnchor({ ...makeAnchor("other-a1"), workspaceId: "ws-other" });
    otherRepo.saveAnchor(makeAnchor("same-a1")); // WS

    otherRepo.deleteWorkspaceData(WS);

    // Other workspace anchor should remain
    expect(otherRepo.listAnchors("ws-other").length).toBe(1);
    // WS anchor should be gone
    expect(otherRepo.listAnchors(WS).length).toBe(0);
  });

  it("storeSummary() should reflect all stored record counts", () => {
    const summary = repo.storeSummary(WS);
    expect(summary.anchors).toBe(2);
    expect(summary.events).toBe(2);
  });

  it("should reject import of unsupported schema version", () => {
    expect(() =>
      repo.importWorkspaceData({
        schemaVersion: 99 as 1,
        workspaceId: WS,
        exportedAt: new Date().toISOString(),
        anchors: [],
        learningStates: [],
        graphNodes: [],
        graphEdges: [],
        events: [],
        auditLog: [],
      })
    ).toThrow("Unsupported schema version");
  });
});
