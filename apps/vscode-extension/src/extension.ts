import * as vscode from "vscode";
import { CoachCommands } from "@codedrona/contracts";
import { AnchorManager, LearningStateEngine, PredictionEngine } from "@codedrona/knowledge-engine";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";
import { CoachWebviewProvider } from "./coach-webview.js";
import { DecorationManager } from "./decorations.js";
import { AnchorExplorerProvider } from "./anchor-explorer.js";
import { LearningDashboardProvider } from "./learning-dashboard.js";
import { GraphViewProvider } from "./graph-view.js";
import { SandboxManager } from "./sandbox-manager.js";
import { DebugWorkflowService } from "./debug-workflow.js";

export function activate(context: vscode.ExtensionContext): void {
  // ── Core services ──────────────────────────────────────────────────────────
  const learningEngine = new LearningStateEngine();
  const predictionEngine = new PredictionEngine();
  const anchorManager = new AnchorManager(undefined, learningEngine);
  const diffManager = new DiffManager();
  const secretManager = new SecretManager(context.secrets);
  const decorationManager = new DecorationManager(anchorManager);
  const anchorExplorer = new AnchorExplorerProvider(anchorManager);

  // ── M4 services ────────────────────────────────────────────────────────────
  const sandboxManager = new SandboxManager(diffManager);
  const debugWorkflow = new DebugWorkflowService(anchorManager);

  // ── Webview providers ──────────────────────────────────────────────────────
  const learningDashboard = new LearningDashboardProvider(
    context.extensionUri,
    learningEngine,
    predictionEngine
  );

  const graphViewProvider = new GraphViewProvider(
    context.extensionUri,
    anchorManager
  );

  // ── Tree view: Knowledge Anchors ───────────────────────────────────────────
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("codedrona.anchorExplorer", anchorExplorer)
  );

  // ── Webview: Learning Dashboard ────────────────────────────────────────────
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      LearningDashboardProvider.viewType,
      learningDashboard
    )
  );

  // ── Webview: Living Architecture Map ──────────────────────────────────────
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      GraphViewProvider.viewType,
      graphViewProvider
    )
  );

  // ── Editor decoration events ───────────────────────────────────────────────
  context.subscriptions.push(
    decorationManager,
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      decorationManager.updateDecorations(editor);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (
        vscode.window.activeTextEditor &&
        event.document === vscode.window.activeTextEditor.document
      ) {
        decorationManager.updateDecorations(vscode.window.activeTextEditor);
      }
    })
  );

  // ── M4: Watch diagnostics and surface debug hypotheses ────────────────────
  // In-memory graph store; the graph is lazily populated when refreshGraph runs
  let currentGraphNodes: import("@codedrona/contracts").GraphNode[] = [];
  let currentGraphEdges: import("@codedrona/contracts").GraphEdge[] = [];

  context.subscriptions.push(
    debugWorkflow.watchDiagnostics(
      (analysis) => {
        if (analysis.hypotheses.length === 0) return;
        const top = analysis.hypotheses[0];
        vscode.window.showWarningMessage(
          `CodeDrona Debug: ${top.description}`,
          "Show Hypotheses"
        ).then((choice) => {
          if (choice === "Show Hypotheses") {
            const output = vscode.window.createOutputChannel("CodeDrona Debug");
            output.clear();
            output.appendLine(`═══ Debug Hypotheses for: ${analysis.context.fileUri} ═══`);
            output.appendLine(`Error: ${analysis.context.message}`);
            output.appendLine("───");
            for (const h of analysis.hypotheses) {
              output.appendLine(`[${h.rank}] ${h.description} (${h.confidence} confidence)`);
              output.appendLine(`    Experiment: ${h.suggestedExperiment}`);
              output.appendLine("");
            }
            output.show(true);
          }
        });
      },
      () => ({ nodes: currentGraphNodes, edges: currentGraphEdges })
    )
  );

  // ── Coach webview (must come after M4 services are constructed) ────────────
  const coachProvider = new CoachWebviewProvider(
    context.extensionUri,
    diffManager,
    secretManager,
    anchorManager,
    () => {
      anchorExplorer.refresh();
      decorationManager.updateDecorations(vscode.window.activeTextEditor);
    },
    learningDashboard,
    learningEngine
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      CoachWebviewProvider.viewType,
      coachProvider
    )
  );

  // ── Commands ───────────────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand(CoachCommands.START_TASK, async () => {
      const input = await vscode.window.showInputBox({
        prompt: "Describe the outcome or feature you would like to build with CodeDrona",
        placeHolder: "e.g., Add token refresh logic to authentication service",
      });
      if (input) {
        vscode.window.showInformationMessage(`CodeDrona: Initialized task planning for "${input}"`);
      }
    }),

    vscode.commands.registerCommand(CoachCommands.EXPLAIN_SELECTION, () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showWarningMessage("Please select code to explain with CodeDrona.");
        return;
      }
      const selectedText = editor.document.getText(editor.selection);
      vscode.window.showInformationMessage(
        `CodeDrona: Analyzing selected block (${selectedText.split("\n").length} lines)`
      );
    }),

    vscode.commands.registerCommand(CoachCommands.REVIEW_DIFF, () => {
      vscode.window.showInformationMessage("CodeDrona: Diff review panel focused in Coach sidebar.");
    }),

    vscode.commands.registerCommand(CoachCommands.OPEN_ANCHOR, (anchorId?: string) => {
      if (anchorId) {
        const anchor = anchorManager.getAnchor(anchorId);
        if (anchor) {
          vscode.window.showInformationMessage(`CodeDrona: Opened anchor "${anchor.content.whyStack.what}"`);
          return;
        }
      }
      vscode.window.showInformationMessage("CodeDrona: Knowledge Anchor explorer opened.");
    }),

    vscode.commands.registerCommand(CoachCommands.RUN_PREDICTION, () => {
      const anchors = anchorManager.listAnchors("default-workspace");
      if (anchors.length > 0) {
        const lastAnchor = anchors[anchors.length - 1];
        learningDashboard.triggerPrediction(lastAnchor.content);
        vscode.window.showInformationMessage("CodeDrona: Prediction challenge launched in Learning Dashboard.");
      } else {
        vscode.window.showWarningMessage("CodeDrona: No Knowledge Anchors available for prediction. Approve a diff block first.");
      }
    }),

    vscode.commands.registerCommand(CoachCommands.REFRESH_GRAPH, async () => {
      await graphViewProvider.refresh();
      vscode.window.showInformationMessage("CodeDrona: Living architecture map refreshed.");
    }),

    vscode.commands.registerCommand(CoachCommands.EXPORT_LEARNING_DATA, () => {
      const dashboard = learningEngine.getDashboard("default-workspace", "default-user");
      const output = vscode.window.createOutputChannel("CodeDrona Learning Data");
      output.clear();
      output.appendLine("═══════════════════════════════════════════");
      output.appendLine("  CodeDrona Learning State Export");
      output.appendLine("═══════════════════════════════════════════");
      output.appendLine(`Total Concepts: ${dashboard.totalConcepts}`);
      output.appendLine(`Average Mastery: ${Math.round(dashboard.averageMastery * 100)}%`);
      output.appendLine(`Mastered: ${dashboard.conceptsMastered}`);
      output.appendLine(`In Progress: ${dashboard.conceptsInProgress}`);
      output.appendLine(`Needing Review: ${dashboard.conceptsNeedingReview}`);
      output.appendLine(`Active Misconceptions: ${dashboard.misconceptionCount}`);
      output.appendLine("───────────────────────────────────────────");
      for (const c of dashboard.concepts) {
        output.appendLine(
          `  ${c.conceptId}: ${Math.round(c.mastery * 100)}% mastery, ${c.exposure} exposures${c.needsReview ? " ⚠ REVIEW" : ""}`
        );
      }
      output.appendLine("═══════════════════════════════════════════");
      output.show(true);
      vscode.window.showInformationMessage("CodeDrona: Learning state exported to output channel.");
    }),

    vscode.commands.registerCommand(CoachCommands.REVERT_CHANGE, async (changeId?: string) => {
      const reverted = await diffManager.revertChange(changeId);
      if (reverted) {
        anchorExplorer.refresh();
        decorationManager.updateDecorations(vscode.window.activeTextEditor);
        vscode.window.showInformationMessage(`CodeDrona: Successfully reverted change "${reverted.summary}".`);
      } else {
        vscode.window.showWarningMessage("CodeDrona: No change available to revert.");
      }
    }),

    // ── M4 commands ──────────────────────────────────────────────────────────

    vscode.commands.registerCommand(CoachCommands.RUN_SANDBOX, async () => {
      const anchors = anchorManager.listAnchors("default-workspace");
      if (anchors.length === 0) {
        vscode.window.showWarningMessage("CodeDrona: No anchors available. Approve a block first.");
        return;
      }
      const anchor = anchors[anchors.length - 1];
      const files = anchor.content.change.files;
      if (files.length === 0) return;

      vscode.window.showInformationMessage("CodeDrona: Running sandbox what-if experiment…");
      try {
        const result = await sandboxManager.runExperiment({
          taskId: anchor.content.taskId,
          blockId: anchor.content.blockId,
          fileRelativePath: files[0],
          newContent: "// sandbox what-if placeholder",
          summary: `Sandbox for ${anchor.content.change.summary}`,
        });
        const status = result.passed ? "✓ Tests passed" : "✗ Tests failed";
        const output = vscode.window.createOutputChannel("CodeDrona Sandbox");
        output.clear();
        output.appendLine(`═══ Sandbox Result: ${status} (${result.durationMs}ms) ═══`);
        output.appendLine(result.output);
        output.show(true);
        vscode.window.showInformationMessage(`CodeDrona Sandbox: ${status}. Change has been reverted.`);
      } catch (err) {
        vscode.window.showErrorMessage(`CodeDrona Sandbox: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand(CoachCommands.DEBUG_ERROR, () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage("CodeDrona: Open a file with errors to use Debug Error.");
        return;
      }
      const diagnostics = vscode.languages.getDiagnostics(editor.document.uri);
      const errors = diagnostics.filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
      if (errors.length === 0) {
        vscode.window.showInformationMessage("CodeDrona: No errors found in the active file.");
        return;
      }

      const diag = errors[0];
      const analysis = debugWorkflow.analyse(
        {
          message: diag.message,
          fileUri: editor.document.uri.fsPath,
          line: diag.range.start.line,
          source: diag.source,
          severity: diag.severity,
        },
        currentGraphNodes,
        currentGraphEdges
      );

      const output = vscode.window.createOutputChannel("CodeDrona Debug");
      output.clear();
      output.appendLine(`═══ Debug Hypotheses ═══`);
      output.appendLine(`Error: ${diag.message}`);
      output.appendLine(`File:  ${editor.document.uri.fsPath}`);
      output.appendLine("───");
      for (const h of analysis.hypotheses) {
        output.appendLine(`[${h.rank}] (${h.confidence}) ${h.description}`);
        output.appendLine(`    → ${h.suggestedExperiment}`);
        output.appendLine("");
      }
      output.show(true);
      vscode.window.showInformationMessage(
        `CodeDrona: Found ${analysis.hypotheses.length} hypothesis(es) for the active error.`
      );
    })
  );
}

export function deactivate(): void {
  // Cleanup handled by context.subscriptions
}
