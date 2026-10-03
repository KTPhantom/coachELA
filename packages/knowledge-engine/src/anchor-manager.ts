import type { KnowledgeAnchor, ExplainabilityContract, Position } from "@codedrona/contracts";
import { ContractValidator } from "@codedrona/explainability";
import { LocalStoreRepository } from "./store/repository.js";
import type { LearningStateEngine } from "./learning-engine.js";

export class AnchorManager {
  private repository: LocalStoreRepository;
  private validator = new ContractValidator();
  private learningEngine?: LearningStateEngine;

  constructor(repository?: LocalStoreRepository, learningEngine?: LearningStateEngine) {
    this.repository = repository ?? new LocalStoreRepository();
    this.learningEngine = learningEngine;
  }

  /** Allows late-binding of the LearningStateEngine (e.g. after extension activation). */
  public setLearningEngine(engine: LearningStateEngine): void {
    this.learningEngine = engine;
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

    const createdAt = new Date().toISOString();
    const anchor: KnowledgeAnchor = {
      id: params.id,
      workspaceId: params.workspaceId,
      blockId: params.blockId,
      source: params.source,
      content: params.content,
      status: "active",
      createdAt,
      updatedAt: createdAt,
      version: 1,
    };

    this.repository.saveAnchor(anchor);

    // Auto-record learning events for every concept in the contract
    if (this.learningEngine) {
      const now = new Date().toISOString();
      for (const concept of params.content.concepts) {
        // Register taxonomy metadata so the engine knows the name + prerequisites
        this.learningEngine.registerConcept({
          id: concept.id,
          name: concept.name,
          prerequisiteIds: concept.prerequisiteIds ?? [],
        });

        // "seen" — developer was exposed to this concept via the anchor
        this.learningEngine.recordEvent({
          id: `evt-seen-${params.id}-${concept.id}`,
          workspaceId: params.workspaceId,
          userId: "default-user",
          conceptId: concept.id,
          kind: "seen",
          payload: { anchorId: params.id, blockId: params.blockId },
          timestamp: now,
        });

        // "explained" — the Why Stack was presented as a full explanation
        this.learningEngine.recordEvent({
          id: `evt-expl-${params.id}-${concept.id}`,
          workspaceId: params.workspaceId,
          userId: "default-user",
          conceptId: concept.id,
          kind: "explained",
          payload: { anchorId: params.id, blockId: params.blockId },
          timestamp: now,
        });
      }
    }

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
