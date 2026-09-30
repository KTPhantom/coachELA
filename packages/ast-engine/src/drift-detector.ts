import type { KnowledgeAnchor, Position } from "@codedrona/contracts";
import { ASTParser } from "./parser.js";

export type DriftResolution =
  | { status: "exact"; anchorId: string }
  | { status: "shifted"; anchorId: string; newStart: Position; newEnd: Position }
  | { status: "stale"; anchorId: string; reason: string };

export class DriftDetector {
  private parser = new ASTParser();

  /**
   * Evaluates if a KnowledgeAnchor still maps cleanly to the updated file content.
   */
  public resolveAnchor(anchor: KnowledgeAnchor, updatedFileContent: string): DriftResolution {
    const analysis = this.parser.parseFile(anchor.source.uri, updatedFileContent);

    // 1. Symbol matching if symbol identifier is present
    if (anchor.source.symbol) {
      const match = analysis.symbols.find((s) => s.name === anchor.source.symbol);
      if (match) {
        const isSameRange =
          match.range.start.line === anchor.source.start.line &&
          match.range.start.character === anchor.source.start.character;

        if (isSameRange) {
          return { status: "exact", anchorId: anchor.id };
        }
        return {
          status: "shifted",
          anchorId: anchor.id,
          newStart: match.range.start,
          newEnd: match.range.end,
        };
      }
      return {
        status: "stale",
        anchorId: anchor.id,
        reason: `Target symbol "${anchor.source.symbol}" no longer found in ${anchor.source.uri}`,
      };
    }

    // 2. Line range check if no symbol specified
    const lines = updatedFileContent.split("\n");
    if (anchor.source.start.line >= lines.length) {
      return {
        status: "stale",
        anchorId: anchor.id,
        reason: `File truncated. Original anchor start line ${anchor.source.start.line} exceeds total lines (${lines.length})`,
      };
    }

    return { status: "exact", anchorId: anchor.id };
  }
}
