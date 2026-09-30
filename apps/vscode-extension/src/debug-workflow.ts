import * as vscode from "vscode";
import { GraphProjectionService } from "@codedrona/ast-engine";
import { AnchorManager } from "@codedrona/knowledge-engine";
import type { GraphNode, GraphEdge } from "@codedrona/contracts";

/**
 * Severity mirror — kept in sync with vscode.DiagnosticSeverity so
 * DiagnosticContext can be constructed without importing vscode directly,
 * enabling pure unit tests.
 */
export const DiagnosticSeverity = {
  Error:       0,
  Warning:     1,
  Information: 2,
  Hint:        3,
} as const;
export type DiagnosticSeverityValue = typeof DiagnosticSeverity[keyof typeof DiagnosticSeverity];

export interface DebugHypothesis {
  id: string;
  /** Lower rank = higher priority (1 is most likely) */
  rank: number;
  description: string;
  confidence: "low" | "medium" | "high";
  relatedAnchorIds: string[];
  relatedNodeIds: string[];
  suggestedExperiment: string;
}

export interface DiagnosticContext {
  /** The diagnostic message text */
  message: string;
  /** File URI where the error occurred */
  fileUri: string;
  /** Zero-based line number of the error */
  line: number;
  /** Diagnostic source (e.g. "ts", "eslint") */
  source?: string;
  /**
   * Severity value — use DiagnosticSeverity.Error (0) etc. in tests;
   * vscode.DiagnosticSeverity values are identical numerically.
   */
  severity: DiagnosticSeverityValue;
}

export interface DebugAnalysis {
  context: DiagnosticContext;
  hypotheses: DebugHypothesis[];
  relatedAnchors: string[];   // anchor IDs
  relatedNodes: string[];     // graph node IDs
}

/**
 * DebugWorkflowService implements the M4 debugging flow:
 *   1. Receive a diagnostic (error/warning) from VS Code.
 *   2. Locate affected graph nodes (file + symbol neighbourhood).
 *   3. Find Knowledge Anchors whose source URI overlaps the error file.
 *   4. Rank hypotheses based on anchor risks, misconceptions, and graph proximity.
 *   5. Return structured DebugHypothesis[] ready for the Coach webview and
 *      the Tutor Agent to turn into prediction questions.
 *
 * Design: pure data transformation — no mutations, no FS I/O.
 * The extension host feeds it diagnostics and the current graph/anchor state.
 */
export class DebugWorkflowService {
  private readonly _projection = new GraphProjectionService();

  constructor(private readonly _anchorManager: AnchorManager) {}

  /**
   * Analyses a diagnostic and returns a ranked set of hypotheses.
   * @param ctx  The diagnostic to analyse.
   * @param nodes  Current graph node set.
   * @param edges  Current graph edge set.
   */
  public analyse(
    ctx: DiagnosticContext,
    nodes: GraphNode[],
    edges: GraphEdge[]
  ): DebugAnalysis {
    // 1. Find graph nodes for the affected file
    const fileNodes = this._projection.findNodesByFile(ctx.fileUri, nodes);
    const neighborhood = fileNodes.length > 0
      ? this._projection.getNeighborhood(fileNodes[0].id, nodes, edges)
      : { nodes: [], edges: [] };

    const relatedNodeIds = neighborhood.nodes.map((n) => n.id);

    // 2. Find anchors whose source file overlaps
    const anchors = this._anchorManager
      .listAnchors()
      .filter((a) =>
        ctx.fileUri.includes(a.source.uri) || a.source.uri.includes(ctx.fileUri)
      );
    const relatedAnchorIds = anchors.map((a) => a.id);

    // 3. Build hypotheses
    const hypotheses: DebugHypothesis[] = [];

    // Hypothesis from anchor risks
    for (const anchor of anchors) {
      for (const risk of anchor.content.risks) {
        const overlap = this._messageOverlap(ctx.message, risk.description);
        if (overlap > 0 || risk.severity === "high") {
          hypotheses.push({
            id: `hyp-risk-${anchor.id}-${hypotheses.length}`,
            rank: risk.severity === "high" ? 1 : risk.severity === "medium" ? 2 : 3,
            description: `Risk from anchor "${anchor.content.change.summary}": ${risk.description}`,
            confidence: risk.severity === "high" ? "high" : risk.severity === "medium" ? "medium" : "low",
            relatedAnchorIds: [anchor.id],
            relatedNodeIds: fileNodes.map((n) => n.id),
            suggestedExperiment:
              risk.mitigation ??
              `Check the invariant described in anchor "${anchor.content.whyStack.what.slice(0, 60)}…" and run the associated test.`,
          });
        }
      }
    }

    // Hypothesis from anchor whatBreaks matching diagnostic message
    for (const anchor of anchors) {
      const whatBreaks = anchor.content.whyStack.whatBreaks;
      if (this._messageOverlap(ctx.message, whatBreaks) > 0) {
        hypotheses.push({
          id: `hyp-break-${anchor.id}`,
          rank: 2,
          description: `Known failure mode: "${whatBreaks.slice(0, 120)}"`,
          confidence: "high",
          relatedAnchorIds: [anchor.id],
          relatedNodeIds: relatedNodeIds,
          suggestedExperiment: `Verify the invariant: "${anchor.content.whyStack.what}". Then run verification: ${anchor.content.verification[0]?.instruction ?? "see anchor"}`,
        });
      }
    }

    // Hypothesis from error message keywords vs graph node labels
    const errorKeywords = this._extractKeywords(ctx.message);
    const matchedNodes = nodes.filter((n) =>
      errorKeywords.some((kw) => n.label.toLowerCase().includes(kw))
    );
    if (matchedNodes.length > 0) {
      hypotheses.push({
        id: `hyp-graph-${Date.now()}`,
        rank: 3,
        description: `Graph symbols matching error keywords: ${matchedNodes.map((n) => n.label).slice(0, 5).join(", ")}`,
        confidence: "low",
        relatedAnchorIds: relatedAnchorIds,
        relatedNodeIds: matchedNodes.map((n) => n.id),
        suggestedExperiment:
          `Inspect the highlighted symbols in the graph view and check their call chain for the root cause of: "${ctx.message.slice(0, 80)}"`,
      });
    }

    // Fallback hypothesis when nothing matches
    if (hypotheses.length === 0) {
      hypotheses.push({
        id: `hyp-fallback-${Date.now()}`,
        rank: 1,
        description: `No specific anchor matched. Error: "${ctx.message.slice(0, 120)}"`,
        confidence: "low",
        relatedAnchorIds: [],
        relatedNodeIds: relatedNodeIds,
        suggestedExperiment:
          "Add a breakpoint at the error location, inspect variable state, and check the nearest Knowledge Anchor for relevant invariants.",
      });
    }

    // Sort by rank asc, then confidence desc
    const confOrder = { high: 0, medium: 1, low: 2 };
    hypotheses.sort((a, b) =>
      a.rank !== b.rank
        ? a.rank - b.rank
        : confOrder[a.confidence] - confOrder[b.confidence]
    );

    // Deduplicate by description prefix
    const seen = new Set<string>();
    const unique = hypotheses.filter((h) => {
      const key = h.description.slice(0, 60);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // Re-rank after dedup
    unique.forEach((h, i) => { h.rank = i + 1; });

    return {
      context: ctx,
      hypotheses: unique,
      relatedAnchors: relatedAnchorIds,
      relatedNodes: relatedNodeIds,
    };
  }

  /**
   * Subscribes to VS Code diagnostics changes and calls the callback for
   * every new error-level diagnostic in the workspace.
   *
   * Returns a Disposable so the caller can clean up in deactivate().
   */
  public watchDiagnostics(
    onError: (analysis: DebugAnalysis, nodes: GraphNode[], edges: GraphEdge[]) => void,
    getGraph: () => { nodes: GraphNode[]; edges: GraphEdge[] }
  ): vscode.Disposable {
    return vscode.languages.onDidChangeDiagnostics((event) => {
      for (const uri of event.uris) {
        const diags = vscode.languages.getDiagnostics(uri);
        const errors = diags.filter(
          (d) => d.severity === vscode.DiagnosticSeverity.Error
        );
        if (errors.length === 0) continue;

        const { nodes, edges } = getGraph();
        for (const diag of errors.slice(0, 3)) {  // cap at 3 per file
          const ctx: DiagnosticContext = {
            message: diag.message,
            fileUri: uri.fsPath,
            line: diag.range.start.line,
            source: diag.source,
            // vscode.DiagnosticSeverity.Error === 0, same as our local const
            severity: diag.severity as DiagnosticSeverityValue,
          };
          const analysis = this.analyse(ctx, nodes, edges);
          onError(analysis, nodes, edges);
        }
      }
    });
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private _messageOverlap(msg: string, text: string): number {
    const msgKws = this._extractKeywords(msg);
    const textKws = this._extractKeywords(text);
    const textSet = new Set(textKws);
    return msgKws.filter((k) => textSet.has(k)).length;
  }

  private _extractKeywords(text: string): string[] {
    return text
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 3 && !STOP_WORDS.has(w));
  }
}

const STOP_WORDS = new Set([
  "this", "that", "with", "from", "have", "will", "been", "when", "where",
  "which", "their", "there", "then", "than", "into", "your", "more", "also",
  "does", "type", "error", "cannot", "could", "would", "should", "must",
]);
