import type { KnowledgeAnchor, ExplainabilityContract, Position } from "@codedrona/contracts";
import { ContractValidator } from "@codedrona/explainability";

export class AnchorManager {
  private anchors = new Map<string, KnowledgeAnchor>();
  private validator = new ContractValidator();

  public createAnchor(params: {
    id: string;
    workspaceId: string;
    blockId: string;
    source: { uri: string; start: Position; end: Position; symbol?: string };
    content: ExplainabilityContract;
  }): KnowledgeAnchor {
    const report = this.validator.validate(params.content);
    if (!report.isValid) {
      throw new Error(`Cannot create KnowledgeAnchor with invalid contract: ${report.errors.join("; ")}`);
    }

    const anchor: KnowledgeAnchor = {
      id: params.id,
      workspaceId: params.workspaceId,
      blockId: params.blockId,
      source: params.source,
      content: params.content,
      status: "active",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };

    this.anchors.set(anchor.id, anchor);
    return anchor;
  }

  public getAnchor(id: string): KnowledgeAnchor | undefined {
    return this.anchors.get(id);
  }

  public findByFile(uri: string): KnowledgeAnchor[] {
    return Array.from(this.anchors.values()).filter((a) => a.source.uri === uri);
  }

  public markStale(id: string): boolean {
    const anchor = this.anchors.get(id);
    if (!anchor) return false;
    anchor.status = "stale";
    anchor.updatedAt = new Date().toISOString();
    return true;
  }

  public listAnchors(workspaceId?: string): KnowledgeAnchor[] {
    const all = Array.from(this.anchors.values());
    if (!workspaceId) return all;
    return all.filter((a) => a.workspaceId === workspaceId);
  }
}
