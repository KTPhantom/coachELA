import type { GraphNode, GraphEdge } from "@codedrona/contracts";
import type { FileAnalysisResult } from "./types.js";

export interface ProjectGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export class GraphBuilder {
  /**
   * Projects raw AST analysis facts into a structured relational Graph.
   */
  public buildGraph(analyses: FileAnalysisResult[]): ProjectGraph {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const nodeIds = new Set<string>();

    for (const analysis of analyses) {
      // 1. File node
      const fileNodeId = `file:${analysis.uri}`;
      if (!nodeIds.has(fileNodeId)) {
        nodeIds.add(fileNodeId);
        nodes.push({
          id: fileNodeId,
          kind: "file",
          label: analysis.uri,
          uri: analysis.uri,
          metadata: { language: analysis.language },
        });
      }

      // 2. Symbol nodes
      for (const sym of analysis.symbols) {
        const symNodeId = `symbol:${analysis.uri}#${sym.name}`;
        if (!nodeIds.has(symNodeId)) {
          nodeIds.add(symNodeId);
          nodes.push({
            id: symNodeId,
            kind: "symbol",
            label: sym.name,
            uri: analysis.uri,
            range: sym.range,
            metadata: {
              symbolKind: sym.kind,
              parentSymbol: sym.parentSymbol,
            },
          });
        }

        // Edge: file contains symbol
        edges.push({
          from: fileNodeId,
          to: symNodeId,
          kind: "writes", // or defines
          evidence: [`Defined in ${analysis.uri} at line ${sym.range.start.line + 1}`],
        });
      }

      // 3. Import edges
      for (const imp of analysis.imports) {
        const importNodeId = `package:${imp.source}`;
        if (!nodeIds.has(importNodeId)) {
          nodeIds.add(importNodeId);
          nodes.push({
            id: importNodeId,
            kind: "package",
            label: imp.source,
            metadata: { importedSymbols: imp.importedSymbols },
          });
        }

        edges.push({
          from: fileNodeId,
          to: importNodeId,
          kind: "imports",
          evidence: [`Import statement at line ${imp.line}`],
        });
      }

      // 4. Call edges
      for (const call of analysis.calls) {
        const callerId = call.caller
          ? `symbol:${analysis.uri}#${call.caller}`
          : fileNodeId;
        const calleeId = `symbol:#${call.callee}`;

        edges.push({
          from: callerId,
          to: calleeId,
          kind: "calls",
          evidence: [`Invocation at line ${call.line}`],
        });
      }
    }

    return { nodes, edges };
  }
}
