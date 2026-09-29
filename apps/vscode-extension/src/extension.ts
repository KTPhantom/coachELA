import * as vscode from "vscode";
import { CoachCommands } from "@codedrona/contracts";
import { AnchorManager, LearningStateEngine } from "@codedrona/knowledge-engine";

export function activate(context: vscode.ExtensionContext): void {
  const anchorManager = new AnchorManager();
  const learningEngine = new LearningStateEngine();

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
      vscode.window.showInformationMessage("CodeDrona: Diff review panel opened.");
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
    })
  );

  // Register Coach Webview Sidebar Provider
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("codedrona.coachView", {
      resolveWebviewView(webviewView) {
        webviewView.webview.options = {
          enableScripts: true,
        };
        webviewView.webview.html = `
          <!DOCTYPE html>
          <html lang="en">
          <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>CodeDrona Coach</title>
            <style>
              body {
                font-family: var(--vscode-font-family);
                padding: 12px;
                color: var(--vscode-foreground);
                background-color: var(--vscode-editor-background);
              }
              h2 {
                font-size: 14px;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                margin-top: 0;
              }
              .badge {
                display: inline-block;
                padding: 2px 8px;
                background-color: var(--vscode-badge-background);
                color: var(--vscode-badge-foreground);
                border-radius: 12px;
                font-size: 11px;
                margin-bottom: 12px;
              }
              p {
                font-size: 12px;
                line-height: 1.5;
                color: var(--vscode-descriptionForeground);
              }
            </style>
          </head>
          <body>
            <h2>CodeDrona AI Coach</h2>
            <div class="badge">Safe Mode Active</div>
            <p>Ready to guide you through building software with durable understanding.</p>
          </body>
          </html>
        `;
      },
    })
  );
}

export function deactivate(): void {
  // Cleanup resources when extension is deactivated
}
