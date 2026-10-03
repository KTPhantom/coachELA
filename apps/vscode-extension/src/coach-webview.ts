import * as vscode from "vscode";
import type { WebviewAction, HostNotification } from "@codedrona/contracts";
import { WorkspaceContextReader } from "./context-reader.js";
import { TaskPlanner, type TaskPlan } from "./planner.js";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";
import { AnchorManager, LearningStateEngine } from "@codedrona/knowledge-engine";
import type { LearningDashboardProvider } from "./learning-dashboard.js";

export interface CoachTaskRunSummary {
  taskId: string;
  finalState: string;
  summary: string;
  applied: boolean;
}

export class CoachWebviewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "codedrona.coachView";
  private _view?: vscode.WebviewView;
  private _currentPlan?: TaskPlan;
  private _planner = new TaskPlanner();

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _diffManager: DiffManager,
    private readonly _secretManager: SecretManager,
    private readonly _anchorManager: AnchorManager,
    private readonly _onAnchorCreated?: () => void,
    private readonly _learningDashboard?: LearningDashboardProvider,
    private readonly _learningEngine?: LearningStateEngine,
    private readonly _runOrchestratedTask?: (prompt: string) => Promise<CoachTaskRunSummary>
  ) {}

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    // Message bridge listener
    webviewView.webview.onDidReceiveMessage(async (action: WebviewAction) => {
      await this._handleWebviewAction(action);
    });

    // Send initial settings state
    this._sendSettingsStatus();
  }

  private async _sendSettingsStatus(): Promise<void> {
    const configured = await this._secretManager.getConfiguredProviders();
    this._postMessage({
      type: "settings.status",
      payload: {
        providersConfigured: configured,
        activeModel: configured.length > 0 ? configured[0] : "Mock Provider (Local M0/M1)",
      },
    });
  }

  private async _handleWebviewAction(action: WebviewAction): Promise<void> {
    try {
      switch (action.type) {
        case "task.start": {
          if (this._runOrchestratedTask) {
            this._postMessage({
              type: "state.updated",
              payload: { state: "Running agent workflow; awaiting approval before changes or test commands..." },
            });
            const run = await this._runOrchestratedTask(action.payload.prompt);
            this._postMessage({
              type: "state.updated",
              payload: {
                taskId: run.taskId,
                state: run.summary,
                plan: [{
                  id: run.taskId,
                  title: `Agent workflow: ${run.finalState}`,
                  status: run.applied ? "applied" : "rejected",
                }],
              },
            });
            break;
          }

          const snapshot = WorkspaceContextReader.getSnapshot();
          this._postMessage({
            type: "state.updated",
            payload: { state: "Analyzing workspace and planning task..." },
          });

          const plan = await this._planner.planTask(action.payload.prompt, snapshot);
          this._currentPlan = plan;

          this._postMessage({
            type: "state.updated",
            payload: {
              taskId: plan.taskId,
              state: "Plan generated. Review proposed diff and Why Stack.",
              plan: plan.blocks.map((b) => ({
                id: b.id,
                title: b.title,
                status: b.status,
              })),
              activeBlockId: plan.blocks[0]?.id,
            },
          });

          const firstBlock = plan.blocks[0];
          if (firstBlock) {
            this._postMessage({
              type: "diff.preview",
              payload: {
                taskId: plan.taskId,
                blockId: firstBlock.id,
                files: [firstBlock.targetFile],
                diff: firstBlock.diffPreview,
                summary: firstBlock.summary,
                whyStack: firstBlock.contract.whyStack,
              },
            });
          }
          break;
        }

        case "diff.approve": {
          if (!this._currentPlan) return;
          const block = this._currentPlan.blocks.find((b) => b.id === action.payload.blockId);
          if (!block) return;

          // Apply workspace edit via DiffManager
          const record = await this._diffManager.applyBlockChange({
            taskId: this._currentPlan.taskId,
            blockId: block.id,
            fileRelativePath: block.targetFile,
            newContent: block.newContent,
            summary: block.summary,
          });

          // Create Knowledge Anchor
          this._anchorManager.createAnchor({
            id: `anchor-${Date.now()}`,
            workspaceId: "default-workspace",
            blockId: block.id,
            source: {
              uri: block.targetFile,
              start: { line: 0, character: 0 },
              end: { line: 10, character: 0 },
            },
            content: block.contract,
          });

          this._onAnchorCreated?.();

          // Record learning events for concepts in this block
          for (const concept of block.contract.concepts) {
            this._learningEngine?.recordEvent({
              id: `evt-apply-${Date.now()}-${concept.id}`,
              workspaceId: "default-workspace",
              userId: "default-user",
              conceptId: concept.id,
              kind: "modified",
              payload: { blockId: block.id, summary: block.summary },
              timestamp: new Date().toISOString(),
            });
          }

          // Trigger prediction challenge in Learning Dashboard
          this._learningDashboard?.triggerPrediction(block.contract);

          block.status = "applied";

          this._postMessage({
            type: "change.applied",
            payload: {
              changeId: record.changeId,
              blockId: block.id,
              files: [block.targetFile],
              summary: block.summary,
              canUndo: this._diffManager.canUndo(),
            },
          });

          vscode.window.showInformationMessage(
            `CodeDrona: Block applied and Knowledge Anchor created for ${block.targetFile}.`
          );
          break;
        }

        case "diff.reject": {
          if (!this._currentPlan) return;
          const block = this._currentPlan.blocks.find((b) => b.id === action.payload.blockId);
          if (block) {
            block.status = "rejected";
            this._postMessage({
              type: "state.updated",
              payload: {
                taskId: this._currentPlan.taskId,
                state: "Diff rejected by user. You can refine your prompt or start a new task.",
              },
            });
            vscode.window.showInformationMessage("CodeDrona: Diff rejected. Workspace unchanged.");
          }
          break;
        }

        case "change.undo": {
          const reverted = await this._diffManager.revertChange(action.payload.changeId);
          if (reverted) {
            this._postMessage({
              type: "change.reverted",
              payload: {
                changeId: reverted.changeId,
                message: `Successfully reverted change to ${reverted.summary}`,
              },
            });
            vscode.window.showInformationMessage(
              `CodeDrona: Successfully reverted change "${reverted.summary}".`
            );
          } else {
            this._postMessage({
              type: "error",
              payload: { message: "No change available to revert." },
            });
          }
          break;
        }

        case "secrets.saveKey": {
          await this._secretManager.setApiKey(action.payload.provider, action.payload.apiKey);
          await this._sendSettingsStatus();
          vscode.window.showInformationMessage(
            `CodeDrona: API Key saved for provider "${action.payload.provider}".`
          );
          break;
        }

        case "settings.request": {
          await this._sendSettingsStatus();
          break;
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this._postMessage({ type: "error", payload: { message: msg } });
      vscode.window.showErrorMessage(`CodeDrona: ${msg}`);
    }
  }

  private _postMessage(notification: HostNotification): void {
    if (this._view) {
      this._view.webview.postMessage(notification);
    }
  }

  private _getHtmlForWebview(_webview: vscode.Webview): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CodeDrona Coach</title>
  <style>
    :root {
      --bg: var(--vscode-sideBar-background, #1e1e1e);
      --fg: var(--vscode-sideBar-foreground, #cccccc);
      --card-bg: var(--vscode-editor-background, #252526);
      --border: var(--vscode-widget-border, #3c3c3c);
      --btn-bg: var(--vscode-button-background, #0e639c);
      --btn-fg: var(--vscode-button-foreground, #ffffff);
      --btn-hover: var(--vscode-button-hoverBackground, #1177bb);
      --badge-bg: var(--vscode-badge-background, #4d4d4d);
      --badge-fg: var(--vscode-badge-foreground, #ffffff);
      --diff-add-bg: rgba(46, 160, 67, 0.15);
      --diff-add-fg: #3fb950;
      --diff-del-bg: rgba(248, 81, 73, 0.15);
      --diff-del-fg: #f85149;
    }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto);
      padding: 12px;
      margin: 0;
      color: var(--fg);
      background-color: var(--bg);
      font-size: 13px;
    }
    /* ── Accessibility: reduced-motion & focus management ──────────────────── */
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; }
    }
    :focus-visible { outline: 2px solid var(--btn-bg, #0e639c); outline-offset: 2px; }
    :focus:not(:focus-visible) { outline: none; }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0;
      margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
    button, [role="button"] { cursor: pointer; }
    button:disabled, [aria-disabled="true"] { cursor: not-allowed; opacity: .6; }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }
    .title {
      font-weight: 600;
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .badge {
      font-size: 10px;
      padding: 2px 6px;
      background: var(--badge-bg);
      color: var(--badge-fg);
      border-radius: 10px;
      font-weight: 500;
    }
    .input-box {
      width: 100%;
      box-sizing: border-box;
      background: var(--card-bg);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 8px;
      font-family: inherit;
      resize: vertical;
      min-height: 56px;
      margin-bottom: 8px;
    }
    .btn {
      background: var(--btn-bg);
      color: var(--btn-fg);
      border: none;
      border-radius: 3px;
      padding: 6px 12px;
      cursor: pointer;
      font-weight: 500;
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .btn:hover {
      background: var(--btn-hover);
    }
    .btn-secondary {
      background: transparent;
      border: 1px solid var(--border);
      color: var(--fg);
    }
    .btn-secondary:hover {
      background: var(--card-bg);
    }
    .btn-danger {
      background: #c53030;
      color: #fff;
    }
    .btn-danger:hover {
      background: #e53e3e;
    }
    .status-text {
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
      margin: 8px 0;
      font-style: italic;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 10px;
      margin-top: 12px;
    }
    .card-title {
      font-weight: 600;
      font-size: 12px;
      margin-bottom: 6px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .why-stack {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin: 8px 0;
      font-size: 12px;
    }
    .why-item {
      padding: 4px 6px;
      background: rgba(255, 255, 255, 0.03);
      border-left: 2px solid var(--btn-bg);
      border-radius: 2px;
    }
    .why-label {
      font-weight: 600;
      font-size: 10px;
      text-transform: uppercase;
      opacity: 0.8;
      display: block;
      margin-bottom: 2px;
    }
    .diff-container {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      background: #181818;
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 6px;
      overflow-x: auto;
      white-space: pre;
      line-height: 1.4;
      margin: 8px 0;
    }
    .diff-add {
      background: var(--diff-add-bg);
      color: var(--diff-add-fg);
      display: block;
    }
    .diff-del {
      background: var(--diff-del-bg);
      color: var(--diff-del-fg);
      display: block;
    }
    .actions-row {
      display: flex;
      gap: 8px;
      margin-top: 8px;
    }
    .undo-bar {
      margin-top: 12px;
      padding: 8px;
      background: rgba(255, 193, 7, 0.08);
      border: 1px solid rgba(255, 193, 7, 0.3);
      border-radius: 4px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div class="header" role="banner">
    <span class="title">CodeDrona Coach</span>
    <span class="badge" id="modeBadge" aria-live="polite">Safe Mode</span>
  </div>

  <label for="taskInput" class="sr-only">Describe your task goal</label>
  <textarea id="taskInput" class="input-box"
    placeholder="Describe the outcome or feature you want to build..."
    aria-label="Task goal description" aria-multiline="true"></textarea>
  <button id="planBtn" class="btn" style="width: 100%;" aria-label="Plan task with AI Coach">Plan with AI Coach</button>

  <div id="statusDiv" class="status-text" role="status" aria-live="polite">Ready to guide your project.</div>

  <main id="diffSection" style="display: none;" aria-label="Proposed code change"
    role="region">
    <div class="card">
      <div class="card-title">
        <span id="diffSummary">Proposed Block</span>
        <span class="badge" style="background:#2ea043;" aria-label="Awaiting your approval">Awaiting Approval</span>
      </div>
      <div id="whyStackContainer" class="why-stack" role="list" aria-label="Why Stack explanation"></div>
      <div class="diff-container" id="diffPreview" role="region" aria-label="Code diff preview" tabindex="0"></div>
      <div class="actions-row" role="group" aria-label="Diff approval actions">
        <button id="approveBtn" class="btn" style="flex: 2; background: #238636;" aria-label="Approve and apply this change">Approve &amp; Apply</button>
        <button id="rejectBtn" class="btn btn-secondary" style="flex: 1;" aria-label="Reject this change">Reject</button>
      </div>
    </div>
  </main>

  <div id="undoContainer" style="display: none;" role="region" aria-label="Undo last change">
    <div class="undo-bar">
      <span id="undoMsg">Block applied cleanly.</span>
      <button id="undoBtn" class="btn btn-secondary" style="padding: 3px 8px; font-size: 11px;" aria-label="Undo last applied change">Undo Change</button>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    let currentTaskId = null;
    let currentBlockId = null;
    let lastChangeId = null;

    const taskInput = document.getElementById("taskInput");
    const planBtn = document.getElementById("planBtn");
    const statusDiv = document.getElementById("statusDiv");
    const diffSection = document.getElementById("diffSection");
    const diffSummary = document.getElementById("diffSummary");
    const whyStackContainer = document.getElementById("whyStackContainer");
    const diffPreview = document.getElementById("diffPreview");
    const approveBtn = document.getElementById("approveBtn");
    const rejectBtn = document.getElementById("rejectBtn");
    const undoContainer = document.getElementById("undoContainer");
    const undoMsg = document.getElementById("undoMsg");
    const undoBtn = document.getElementById("undoBtn");

    planBtn.addEventListener("click", () => {
      const prompt = taskInput.value.trim();
      if (!prompt) return;
      statusDiv.textContent = "Analyzing workspace and decomposing into reviewable blocks...";
      diffSection.style.display = "none";
      vscode.postMessage({ type: "task.start", payload: { prompt } });
    });

    approveBtn.addEventListener("click", () => {
      if (currentTaskId && currentBlockId) {
        statusDiv.textContent = "Applying workspace edit and creating Knowledge Anchor...";
        vscode.postMessage({
          type: "diff.approve",
          payload: { taskId: currentTaskId, blockId: currentBlockId }
        });
      }
    });

    rejectBtn.addEventListener("click", () => {
      if (currentTaskId && currentBlockId) {
        vscode.postMessage({
          type: "diff.reject",
          payload: { taskId: currentTaskId, blockId: currentBlockId }
        });
        diffSection.style.display = "none";
      }
    });

    undoBtn.addEventListener("click", () => {
      if (lastChangeId) {
        statusDiv.textContent = "Reverting previous change...";
        vscode.postMessage({
          type: "change.undo",
          payload: { changeId: lastChangeId }
        });
      }
    });

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg) return;

      switch (msg.type) {
        case "state.updated": {
          statusDiv.textContent = msg.payload.state;
          if (msg.payload.taskId) currentTaskId = msg.payload.taskId;
          if (msg.payload.activeBlockId) currentBlockId = msg.payload.activeBlockId;
          break;
        }

        case "diff.preview": {
          currentTaskId = msg.payload.taskId;
          currentBlockId = msg.payload.blockId;
          diffSummary.textContent = msg.payload.summary || "Proposed Block";

          // Render Why Stack
          const stack = msg.payload.whyStack;
          whyStackContainer.innerHTML = '';
          if (stack) {
            const fields = [
              { key: "what", label: "What" },
              { key: "why", label: "Why" },
              { key: "whyHere", label: "Why Here" },
              { key: "whyNot", label: "Why Not (Alternative)" },
              { key: "whatBreaks", label: "What Breaks" }
            ];
            for (const f of fields) {
              if (stack[f.key]) {
                const el = document.createElement("div");
                el.className = "why-item";
                el.innerHTML = '<span class="why-label">' + f.label + '</span>' + escapeHtml(stack[f.key]);
                whyStackContainer.appendChild(el);
              }
            }
          }

          // Format diff lines
          diffPreview.innerHTML = formatDiff(msg.payload.diff);
          diffSection.style.display = "block";
          break;
        }

        case "change.applied": {
          diffSection.style.display = "none";
          lastChangeId = msg.payload.changeId;
          undoMsg.textContent = "Applied to " + msg.payload.files.join(", ");
          undoContainer.style.display = msg.payload.canUndo ? "block" : "none";
          statusDiv.textContent = "Block successfully applied. Knowledge Anchor attached.";
          break;
        }

        case "change.reverted": {
          undoContainer.style.display = "none";
          statusDiv.textContent = msg.payload.message;
          break;
        }

        case "error": {
          statusDiv.textContent = "Error: " + msg.payload.message;
          break;
        }
      }
    });

    function escapeHtml(text) {
      const div = document.createElement("div");
      div.textContent = text;
      return div.innerHTML;
    }

    function formatDiff(raw) {
      if (!raw) return "";
      const lines = raw.split("\\n");
      return lines.map(line => {
        if (line.startsWith("+")) {
          return '<span class="diff-add">' + escapeHtml(line) + '</span>';
        } else if (line.startsWith("-")) {
          return '<span class="diff-del">' + escapeHtml(line) + '</span>';
        }
        return escapeHtml(line);
      }).join("\\n");
    }
  </script>
</body>
</html>`;
  }
}
