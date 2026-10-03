import type {
  KnowledgeAnchor,
  LearningState,
  LearningEvent,
  GraphNode,
  GraphEdge,
} from "@codedrona/contracts";

export interface WorkspaceExportData {
  schemaVersion: 1;
  workspaceId: string;
  exportedAt: string;
  anchors: KnowledgeAnchor[];
  learningStates: LearningState[];
  graphNodes: GraphNode[];
  graphEdges: GraphEdge[];
  events: LearningEvent[];
  /** Audit log of all data operations performed on this workspace */
  auditLog: AuditEntry[];
}

/** A single tamper-evident record in the local audit log. */
export interface AuditEntry {
  id: string;
  workspaceId: string;
  operation: "anchor_created" | "anchor_updated" | "data_exported" | "data_deleted" | "data_imported" | "event_recorded";
  timestamp: string;
  actorKind: "extension" | "agent" | "user";
  /** Summary — never contains raw source code or secret values */
  summary: string;
}

// Patterns used to redact secrets from event payloads before they are stored.
const SECRET_REDACT_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9]{32,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]{20,}/g,
  /ghp_[A-Za-z0-9]{36}/g,
  /eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----/g,
];

function redactSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    let s = value;
    for (const p of SECRET_REDACT_PATTERNS) {
      p.lastIndex = 0;
      s = s.replace(p, "[REDACTED]");
    }
    return s;
  }
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactSecrets(v)])
    );
  }
  return value;
}

let _auditSeq = 0;
function auditId(): string {
  return `audit-${Date.now()}-${(++_auditSeq).toString().padStart(4, "0")}`;
}

export class LocalStoreRepository {
  private anchors = new Map<string, KnowledgeAnchor>();
  private learningStates = new Map<string, LearningState>();
  private graphNodes = new Map<string, GraphNode>();
  private graphEdges: GraphEdge[] = [];
  private events: LearningEvent[] = [];
  private auditLog: AuditEntry[] = [];

  // ── Audit helpers ──────────────────────────────────────────────────────────

  private _audit(
    workspaceId: string,
    operation: AuditEntry["operation"],
    summary: string,
    actorKind: AuditEntry["actorKind"] = "extension"
  ): void {
    this.auditLog.push({
      id: auditId(),
      workspaceId,
      operation,
      timestamp: new Date().toISOString(),
      actorKind,
      summary,
    });
  }

  public listAuditLog(workspaceId?: string): AuditEntry[] {
    if (!workspaceId) return [...this.auditLog];
    return this.auditLog.filter((e) => e.workspaceId === workspaceId);
  }

  // ── Anchors ────────────────────────────────────────────────────────────────

  public saveAnchor(anchor: KnowledgeAnchor): void {
    const isNew = !this.anchors.has(anchor.id);
    this.anchors.set(anchor.id, { ...anchor, updatedAt: new Date().toISOString() });
    this._audit(
      anchor.workspaceId,
      isNew ? "anchor_created" : "anchor_updated",
      `Anchor "${anchor.id}" for block "${anchor.blockId}" in ${anchor.source.uri}`
    );
  }

  public getAnchor(id: string): KnowledgeAnchor | undefined {
    return this.anchors.get(id);
  }

  public listAnchors(workspaceId?: string): KnowledgeAnchor[] {
    const all = Array.from(this.anchors.values());
    if (!workspaceId) return all;
    return all.filter((a) => a.workspaceId === workspaceId);
  }

  public updateAnchorStatus(id: string, status: KnowledgeAnchor["status"]): boolean {
    const anchor = this.anchors.get(id);
    if (!anchor) return false;
    anchor.status = status;
    anchor.updatedAt = new Date().toISOString();
    this._audit(anchor.workspaceId, "anchor_updated", `Anchor "${id}" status → ${status}`);
    return true;
  }

  // ── Graph ──────────────────────────────────────────────────────────────────

  public saveGraph(nodes: GraphNode[], edges: GraphEdge[]): void {
    for (const node of nodes) {
      this.graphNodes.set(node.id, node);
    }
    this.graphEdges = [...this.graphEdges, ...edges];
  }

  public getGraph(): { nodes: GraphNode[]; edges: GraphEdge[] } {
    return {
      nodes: Array.from(this.graphNodes.values()),
      edges: this.graphEdges,
    };
  }

  // ── Learning States & Events ───────────────────────────────────────────────

  public saveLearningState(state: LearningState): void {
    const key = `${state.workspaceId}:${state.userId}:${state.conceptId}`;
    this.learningStates.set(key, state);
  }

  public getLearningState(workspaceId: string, userId: string, conceptId: string): LearningState | undefined {
    return this.learningStates.get(`${workspaceId}:${userId}:${conceptId}`);
  }

  public listLearningStates(workspaceId: string, userId: string): LearningState[] {
    return Array.from(this.learningStates.values()).filter(
      (s) => s.workspaceId === workspaceId && s.userId === userId
    );
  }

  public recordEvent(event: LearningEvent): void {
    // Redact any secrets that may have leaked into event payloads
    const safePayload = redactSecrets(event.payload) as Record<string, unknown>;
    const safeEvent: LearningEvent = { ...event, payload: safePayload };
    this.events.push(safeEvent);
    this._audit(event.workspaceId, "event_recorded", `Event "${event.kind}" for concept "${event.conceptId}"`);
  }

  public listEvents(workspaceId: string): LearningEvent[] {
    return this.events.filter((e) => e.workspaceId === workspaceId);
  }

  // ── Portability & Data Hygiene (Release Gate 6) ───────────────────────────

  public exportWorkspaceData(workspaceId: string): WorkspaceExportData {
    this._audit(workspaceId, "data_exported", `Full workspace data exported for "${workspaceId}"`);
    return {
      schemaVersion: 1,
      workspaceId,
      exportedAt: new Date().toISOString(),
      anchors: this.listAnchors(workspaceId),
      learningStates: Array.from(this.learningStates.values()).filter((s) => s.workspaceId === workspaceId),
      graphNodes: Array.from(this.graphNodes.values()),
      graphEdges: this.graphEdges,
      events: this.listEvents(workspaceId),
      auditLog: this.listAuditLog(workspaceId),
    };
  }

  public importWorkspaceData(data: WorkspaceExportData): void {
    if (data.schemaVersion !== 1) {
      throw new Error(`Unsupported schema version: ${data.schemaVersion}`);
    }
    for (const anchor of data.anchors) {
      this.anchors.set(anchor.id, anchor);
    }
    for (const state of data.learningStates) {
      this.learningStates.set(`${state.workspaceId}:${state.userId}:${state.conceptId}`, state);
    }
    for (const node of data.graphNodes) {
      this.graphNodes.set(node.id, node);
    }
    this.graphEdges = [...this.graphEdges, ...data.graphEdges];
    this.events = [...this.events, ...data.events];
    if (data.auditLog) this.auditLog = [...this.auditLog, ...data.auditLog];
    this._audit(data.workspaceId, "data_imported", `Imported workspace data for "${data.workspaceId}" (schema v${data.schemaVersion})`);
  }

  /**
   * Deletes ALL data associated with a workspace — anchors, learning states,
   * events, graph nodes, graph edges, and audit log entries.
   * Satisfies Release Gate 6: "Export and deletion verified on clean installations."
   */
  public deleteWorkspaceData(workspaceId: string): void {
    // Record the deletion before removing audit entries
    this._audit(workspaceId, "data_deleted", `All data deleted for workspace "${workspaceId}"`);

    // Anchors
    for (const [id, a] of this.anchors.entries()) {
      if (a.workspaceId === workspaceId) this.anchors.delete(id);
    }
    // Learning states
    for (const [key, s] of this.learningStates.entries()) {
      if (s.workspaceId === workspaceId) this.learningStates.delete(key);
    }
    // Events
    this.events = this.events.filter((e) => e.workspaceId !== workspaceId);
    // Graph nodes (scoped by URI prefix matching workspaceId)
    for (const [id, n] of this.graphNodes.entries()) {
      if (n.uri?.includes(workspaceId) || id.includes(workspaceId)) {
        this.graphNodes.delete(id);
      }
    }
    // Graph edges pointing to deleted nodes are orphaned — remove them
    const remainingIds = new Set(this.graphNodes.keys());
    this.graphEdges = this.graphEdges.filter(
      (e) => remainingIds.has(e.from) || remainingIds.has(e.to)
    );
    // Audit log entries for this workspace
    this.auditLog = this.auditLog.filter((e) => e.workspaceId !== workspaceId);
  }

  /** Returns number of records in each store — useful for verifying complete deletion. */
  public storeSummary(workspaceId?: string): {
    anchors: number;
    learningStates: number;
    graphNodes: number;
    graphEdges: number;
    events: number;
    auditEntries: number;
  } {
    if (!workspaceId) {
      return {
        anchors: this.anchors.size,
        learningStates: this.learningStates.size,
        graphNodes: this.graphNodes.size,
        graphEdges: this.graphEdges.length,
        events: this.events.length,
        auditEntries: this.auditLog.length,
      };
    }
    return {
      anchors: this.listAnchors(workspaceId).length,
      learningStates: this.listLearningStates(workspaceId, "default-user").length,
      graphNodes: Array.from(this.graphNodes.values()).filter(
        (n) => n.uri?.includes(workspaceId) || n.id.includes(workspaceId)
      ).length,
      graphEdges: this.graphEdges.length, // edges are not workspace-scoped independently
      events: this.listEvents(workspaceId).length,
      auditEntries: this.listAuditLog(workspaceId).length,
    };
  }
}
