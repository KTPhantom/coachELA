import * as vscode from "vscode";
import { CoachCommands } from "@codedrona/contracts";
import { AnchorManager, LearningStateEngine, PredictionEngine } from "@codedrona/knowledge-engine";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";
import { CoachWebviewProvider } from "./coach-webview.js";
import { DecorationManager } from "./decorations.js";
import { AnchorExplorerProvider } from "./anchor-explorer.js";
import { LearningDashboardProvider } from "./learning-dashboard.js";

export function activate(context: vscode.ExtensionContext): void {
  const learningEngine = new LearningStateEngine();
  const predictionEngine = new PredictionEngine();
  const anchorManager = new AnchorManager(undefined, learningEngine);
  const diffManager = new DiffManager();
  const secretManager = new SecretManager(context.secrets);
  const decorationManager = new DecorationManager(anchorManager);
  const anchorExplorer = new AnchorExplorerProvider(anchorManager);

  // Learning Dashboard webview provider
  const learningDashboard = new LearningDashboardProvider(
    context.extensionUri,
    learningEngine,
    predictionEngine
  );

  // Register Tree View for Knowledge Anchors
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("codedrona.anchorExplorer", anchorExplorer)
  );

  // Register Learning Dashboard webview
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      LearningDashboardProvider.viewType,
      learningDashboard
    )
  );

  // Register Editor Decoration event listeners
  context.subscriptions.push(
    decorationManager,
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      decorationManager.updateDecorations(editor);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (vscode.window.activeTextEditor && event.document === vscode.window.activeTextEditor.document) {
        decorationManager.updateDecorations(vscode.window.activeTextEditor);
      }
    })
  );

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

  // Register Coach Webview Provider
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      CoachWebviewProvider.viewType,
      coachProvider
    )
  );

  // Register commands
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
      // Trigger a prediction from the most recent anchor's contract
      const anchors = anchorManager.listAnchors("default-workspace");
      if (anchors.length > 0) {
        const lastAnchor = anchors[anchors.length - 1];
        learningDashboard.triggerPrediction(lastAnchor.content);
        vscode.window.showInformationMessage("CodeDrona: Prediction challenge launched in Learning Dashboard.");
      } else {
        vscode.window.showWarningMessage("CodeDrona: No Knowledge Anchors available for prediction. Approve a diff block first.");
      }
    }),

    vscode.commands.registerCommand(CoachCommands.REFRESH_GRAPH, () => {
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
        output.appendLine(`  ${c.conceptId}: ${Math.round(c.mastery * 100)}% mastery, ${c.exposure} exposures${c.needsReview ? " ⚠ REVIEW" : ""}`);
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
    })
  );
}

export function deactivate(): void {
  // Cleanup resources when extension is deactivated
}
