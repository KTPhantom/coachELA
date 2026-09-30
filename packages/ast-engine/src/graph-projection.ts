import type { GraphNode, GraphEdge, NodeKind } from "@codedrona/contracts";

export interface GraphFilter {
  /** Only include nodes of this kind */
  kind?: NodeKind;
  /** Only include nodes whose uri contains this substring */
  file?: string;
  /** BFS depth from seed nodes (default: unlimited) */
  depth?: number;
}

export interface GraphSnapshot {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalNodes: number;
  totalEdges: number;
  appliedFilter?: GraphFilter;
}

export interface PathTrace {
  /** Ordered node IDs from source to target */
  path: string[];
  /** Edges traversed in order */
  edges: GraphEdge[];
  found: boolean;
}

/**
 * GraphProjectionService takes the raw node/edge store and produces filtered,
 * serialisable snapshots for the living architecture map webview.
 *
 * Design: all operations are pure projections over the in-memory graph — no
 * mutations, no I/O. The extension host owns the store; this service is a
 * read-only lens over it.
 */
export class GraphProjectionService {
  /**
   * Returns a filtered snapshot of the graph suitable for the webview.
   *
   * Filtering strategy:
   *   1. Start with all nodes, apply kind and file filters.
   *   2. If depth is specified, perform a BFS from the surviving seed nodes and
   *      restrict the result to nodes reachable within that many hops.
   *   3. Only include edges whose both endpoints appear in the surviving node set.
   */
  public project(
    nodes: GraphNode[],
    edges: GraphEdge[],
    filter?: GraphFilter
  ): GraphSnapshot {
    let filtered = nodes;

    if (filter?.kind) {
      filtered = filtered.filter((n) => n.kind === filter.kind);
    }

    if (filter?.file) {
      const needle = filter.file.toLowerCase();
      filtered = filtered.filter(
        (n) =>
          (n.uri ?? "").toLowerCase().includes(needle) ||
          n.label.toLowerCase().includes(needle)
      );
    }

    if (filter?.depth !== undefined && filter.depth >= 0) {
      filtered = this._bfsExpand(filtered, edges, nodes, filter.depth);
    }

    const survivingIds = new Set(filtered.map((n) => n.id));
    const filteredEdges = edges.filter(
      (e) => survivingIds.has(e.from) && survivingIds.has(e.to)
    );

    return {
      nodes: filtered,
      edges: filteredEdges,
      totalNodes: filtered.length,
      totalEdges: filteredEdges.length,
      appliedFilter: filter,
    };
  }

  /**
   * Returns a minimal neighbourhood snapshot centred on a given node ID.
   * Includes the node itself plus all immediately adjacent nodes and edges.
   */
  public getNeighborhood(
    nodeId: string,
    nodes: GraphNode[],
    edges: GraphEdge[]
  ): GraphSnapshot {
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const center = nodeMap.get(nodeId);
    if (!center) {
      return { nodes: [], edges: [], totalNodes: 0, totalEdges: 0 };
    }

    const adjacentEdges = edges.filter(
      (e) => e.from === nodeId || e.to === nodeId
    );

    const neighborIds = new Set<string>([nodeId]);
    for (const e of adjacentEdges) {
      neighborIds.add(e.from);
      neighborIds.add(e.to);
    }

    const neighborNodes = Array.from(neighborIds)
      .map((id) => nodeMap.get(id))
      .filter((n): n is GraphNode => n !== undefined);

    return {
      nodes: neighborNodes,
      edges: adjacentEdges,
      totalNodes: neighborNodes.length,
      totalEdges: adjacentEdges.length,
    };
  }

  /**
   * Finds the shortest path between two node IDs using BFS.
   * Returns the ordered node IDs and traversed edges, or found=false if
   * no path exists.
   */
  public tracePath(
    fromId: string,
    toId: string,
    nodes: GraphNode[],
    edges: GraphEdge[]
  ): PathTrace {
    if (fromId === toId) {
      return { path: [fromId], edges: [], found: true };
    }

    // Build adjacency list (directed)
    const adjacency = new Map<string, Array<{ nodeId: string; edge: GraphEdge }>>();
    for (const e of edges) {
      if (!adjacency.has(e.from)) adjacency.set(e.from, []);
      adjacency.get(e.from)!.push({ nodeId: e.to, edge: e });
    }

    const nodeSet = new Set(nodes.map((n) => n.id));
    const visited = new Set<string>();
    const parent = new Map<string, { nodeId: string; edge: GraphEdge }>();
    const queue: string[] = [fromId];
    visited.add(fromId);

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const { nodeId, edge } of adjacency.get(current) ?? []) {
        if (!nodeSet.has(nodeId) || visited.has(nodeId)) continue;
        parent.set(nodeId, { nodeId: current, edge });
        if (nodeId === toId) {
          return this._reconstructPath(fromId, toId, parent);
        }
        visited.add(nodeId);
        queue.push(nodeId);
      }
    }

    return { path: [], edges: [], found: false };
  }

  /**
   * Returns all nodes whose URI matches a given file path fragment.
   * Used by DebugWorkflowService to locate anchor-related graph nodes.
   */
  public findNodesByFile(fileFragment: string, nodes: GraphNode[]): GraphNode[] {
    const needle = fileFragment.toLowerCase();
    return nodes.filter(
      (n) =>
        (n.uri ?? "").toLowerCase().includes(needle) ||
        n.label.toLowerCase().includes(needle)
    );
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  /**
   * BFS expansion: starting from the seed nodes, walks edges outward
   * up to `depth` hops and returns all reachable nodes (including seeds).
   */
  private _bfsExpand(
    seeds: GraphNode[],
    edges: GraphEdge[],
    allNodes: GraphNode[],
    depth: number
  ): GraphNode[] {
    const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
    const adjacency = new Map<string, string[]>();
    for (const e of edges) {
      if (!adjacency.has(e.from)) adjacency.set(e.from, []);
      adjacency.get(e.from)!.push(e.to);
      // treat as undirected for expansion
      if (!adjacency.has(e.to)) adjacency.set(e.to, []);
      adjacency.get(e.to)!.push(e.from);
    }

    const visited = new Set(seeds.map((n) => n.id));
    let frontier = seeds.map((n) => n.id);

    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const neighbor of adjacency.get(id) ?? []) {
          if (!visited.has(neighbor) && nodeMap.has(neighbor)) {
            visited.add(neighbor);
            next.push(neighbor);
          }
        }
      }
      frontier = next;
      if (frontier.length === 0) break;
    }

    return Array.from(visited)
      .map((id) => nodeMap.get(id))
      .filter((n): n is GraphNode => n !== undefined);
  }

  private _reconstructPath(
    fromId: string,
    toId: string,
    parent: Map<string, { nodeId: string; edge: GraphEdge }>
  ): PathTrace {
    const path: string[] = [];
    const edgesUsed: GraphEdge[] = [];
    let current = toId;

    while (current !== fromId) {
      path.unshift(current);
      const p = parent.get(current)!;
      edgesUsed.unshift(p.edge);
      current = p.nodeId;
    }
    path.unshift(fromId);

    return { path, edges: edgesUsed, found: true };
  }
}
