import * as vscode from "vscode";
import { CoachCommands } from "@codedrona/contracts";
import { AnchorManager, LearningStateEngine } from "@codedrona/knowledge-engine";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";
import { CoachWebviewProvider } from "./coach-webview.js";
import { DecorationManager } from "./decorations.js";
import { AnchorExplorerProvider } from "./anchor-explorer.js";

export function activate(context: vscode.ExtensionContext): void {
  const anchorManager = new AnchorManager();
  const learningEngine = new LearningStateEngine();
  const diffManager = new DiffManager();
  const secretManager = new SecretManager(context.secrets);
  const decorationManager = new DecorationManager(anchorManager);
  const anchorExplorer = new AnchorExplorerProvider(anchorManager);

  // Register Tree View for Knowledge Anchors
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("codedrona.anchorExplorer", anchorExplorer)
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
    }
  );

  // Register Webview Provider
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
      vscode.window.showInformationMessage("CodeDrona: Prediction challenge launched.");
    }),

    vscode.commands.registerCommand(CoachCommands.REFRESH_GRAPH, () => {
      vscode.window.showInformationMessage("CodeDrona: Living architecture map refreshed.");
    }),

    vscode.commands.registerCommand(CoachCommands.EXPORT_LEARNING_DATA, () => {
      vscode.window.showInformationMessage("CodeDrona: Learning state exported.");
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
