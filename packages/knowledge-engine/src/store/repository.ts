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
}

export class LocalStoreRepository {
  private anchors = new Map<string, KnowledgeAnchor>();
  private learningStates = new Map<string, LearningState>();
  private graphNodes = new Map<string, GraphNode>();
  private graphEdges: GraphEdge[] = [];
  private events: LearningEvent[] = [];

  // --- Anchors ---
  public saveAnchor(anchor: KnowledgeAnchor): void {
    this.anchors.set(anchor.id, { ...anchor, updatedAt: new Date().toISOString() });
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
    return true;
  }

  // --- Graph ---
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

  // --- Learning States & Events ---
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
    this.events.push(event);
  }

  public listEvents(workspaceId: string): LearningEvent[] {
    return this.events.filter((e) => e.workspaceId === workspaceId);
  }

  // --- Portability & Data Hygiene (Release Gate 6) ---
  public exportWorkspaceData(workspaceId: string): WorkspaceExportData {
    return {
      schemaVersion: 1,
      workspaceId,
      exportedAt: new Date().toISOString(),
      anchors: this.listAnchors(workspaceId),
      learningStates: Array.from(this.learningStates.values()).filter((s) => s.workspaceId === workspaceId),
      graphNodes: Array.from(this.graphNodes.values()),
      graphEdges: this.graphEdges,
      events: this.listEvents(workspaceId),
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
  }

  public deleteWorkspaceData(workspaceId: string): void {
    for (const [id, a] of this.anchors.entries()) {
      if (a.workspaceId === workspaceId) this.anchors.delete(id);
    }
    for (const [key, s] of this.learningStates.entries()) {
      if (s.workspaceId === workspaceId) this.learningStates.delete(key);
    }
    this.events = this.events.filter((e) => e.workspaceId !== workspaceId);
  }
}
