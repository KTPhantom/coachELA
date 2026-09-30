import type { KnowledgeAnchor, ExplainabilityContract, Position } from "@codedrona/contracts";
import { ContractValidator } from "@codedrona/explainability";
import { LocalStoreRepository } from "./store/repository.js";

export class AnchorManager {
  private repository: LocalStoreRepository;
  private validator = new ContractValidator();

  constructor(repository?: LocalStoreRepository) {
    this.repository = repository ?? new LocalStoreRepository();
  }

  public getRepository(): LocalStoreRepository {
    return this.repository;
  }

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

    this.repository.saveAnchor(anchor);
    return anchor;
  }

  public getAnchor(id: string): KnowledgeAnchor | undefined {
    return this.repository.getAnchor(id);
  }

  public findByFile(uri: string): KnowledgeAnchor[] {
    return this.repository.listAnchors().filter((a) => a.source.uri === uri);
  }

  public markStale(id: string): boolean {
    return this.repository.updateAnchorStatus(id, "stale");
  }

  public listAnchors(workspaceId?: string): KnowledgeAnchor[] {
    return this.repository.listAnchors(workspaceId);
  }
}
