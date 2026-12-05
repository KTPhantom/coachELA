import * as vscode from "vscode";
import type {
  GuidedAction,
  GuidedSessionView,
  HostNotification,
  RevealMode,
  WebviewAction,
} from "@codedrona/contracts";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";

/** Host side of a guided reveal session (06-guided-reveal-spec.md, R1). */
export interface GuidedController {
  /** Generates and stages a solution. Resolves to the session view, or a reason it could not start. */
  start(prompt: string, mode: RevealMode): Promise<{ view: GuidedSessionView } | { reason: string }>;
  act(sessionId: string, action: GuidedAction): Promise<GuidedSessionView>;
}

export class CoachWebviewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "coachela.coachView";
  private _view?: vscode.WebviewView;
  private _busy = false;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _diffManager: DiffManager,
    private readonly _secretManager: SecretManager,
    private readonly _guided: GuidedController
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
    webviewView.webview.html = this._getHtmlForWebview();
    webviewView.webview.onDidReceiveMessage(async (action: WebviewAction) => {
      await this._handleWebviewAction(action);
    });
    void this._sendSettingsStatus();
  }

  /** Starts a guided session from outside the sidebar (the Start Task command). */
  public async startTask(prompt: string): Promise<void> {
    await this._startGuided(prompt, defaultRevealMode());
  }

  /** Sends a notification to the sidebar if it is open. */
  public post(notification: HostNotification): void {
    void this._view?.webview.postMessage(notification);
  }

  private async _sendSettingsStatus(): Promise<void> {
    const configured = await this._secretManager.getConfiguredProviders();
    const provider = vscode.workspace.getConfiguration("coachela").get<string>("provider", "anthropic");
    this.post({
      type: "settings.status",
      payload: { providersConfigured: configured, activeModel: provider },
    });
  }

  private async _startGuided(prompt: string, mode: RevealMode): Promise<void> {
    if (this._busy) {
      this.post({ type: "error", payload: { message: "A session is already being prepared." } });
      return;
    }
    this._busy = true;
    try {
      this.post({ type: "state.updated", payload: { state: "Preparing your guided session…" } });
      const result = await this._guided.start(prompt, mode);
      if ("view" in result) {
        this.post({ type: "guided.session", payload: { view: result.view } });
      } else {
        this.post({ type: "error", payload: { message: result.reason } });
      }
    } finally {
      this._busy = false;
    }
  }

  private async _handleWebviewAction(action: WebviewAction): Promise<void> {
    try {
      switch (action.type) {
        case "task.start":
          await this._startGuided(action.payload.prompt, action.payload.mode ?? defaultRevealMode());
          break;

        case "guided.action": {
          const view = await this._guided.act(action.payload.sessionId, action.payload.action);
          this.post({ type: "guided.session", payload: { view } });
          break;
        }

        case "change.undo": {
          const reverted = await this._diffManager.revertChange(action.payload.changeId);
          if (reverted) {
            this.post({
              type: "change.reverted",
              payload: { changeId: reverted.changeId, message: `Reverted "${reverted.summary}".` },
            });
          } else {
            this.post({ type: "error", payload: { message: "No change available to revert." } });
          }
          break;
        }

        case "secrets.saveKey":
          await this._secretManager.setApiKey(action.payload.provider, action.payload.apiKey);
          await this._sendSettingsStatus();
          break;

        case "settings.request":
          await this._sendSettingsStatus();
          break;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.post({ type: "error", payload: { message: msg } });
    }
  }

  private _getHtmlForWebview(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CoachELA Coach</title>
  <style>
    :root {
      --bg: var(--vscode-sideBar-background, #1e1e1e);
      --fg: var(--vscode-sideBar-foreground, #cccccc);
      --muted: var(--vscode-descriptionForeground, #9d9d9d);
      --card-bg: var(--vscode-editor-background, #252526);
      --border: var(--vscode-widget-border, #3c3c3c);
      --btn-bg: var(--vscode-button-background, #0e639c);
      --btn-fg: var(--vscode-button-foreground, #ffffff);
      --btn-hover: var(--vscode-button-hoverBackground, #1177bb);
      --badge-bg: var(--vscode-badge-background, #4d4d4d);
      --badge-fg: var(--vscode-badge-foreground, #ffffff);
      --ok: var(--vscode-testing-iconPassed, #3fb950);
      --bad: var(--vscode-testing-iconFailed, #f85149);
      --diff-add-bg: rgba(46, 160, 67, 0.15);
      --diff-del-bg: rgba(248, 81, 73, 0.15);
    }
    body { font-family: var(--vscode-font-family, system-ui); padding: 12px; margin: 0;
      color: var(--fg); background: var(--bg); font-size: 13px; }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; }
    }
    :focus-visible { outline: 2px solid var(--btn-bg); outline-offset: 2px; }
    :focus:not(:focus-visible) { outline: none; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; }
    button:disabled { cursor: not-allowed; opacity: .6; }
    .header { display: flex; justify-content: space-between; align-items: center;
      margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
    .title { font-weight: 600; text-transform: uppercase; letter-spacing: .05em; }
    .badge { font-size: 10px; padding: 2px 6px; background: var(--badge-bg); color: var(--badge-fg); border-radius: 10px; }
    textarea, select { width: 100%; box-sizing: border-box; background: var(--card-bg); color: var(--fg);
      border: 1px solid var(--border); border-radius: 4px; padding: 6px; font-family: inherit; }
    textarea { resize: vertical; min-height: 56px; margin-bottom: 8px; }
    .row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
    .row label { white-space: nowrap; }
    .btn { background: var(--btn-bg); color: var(--btn-fg); border: none; border-radius: 3px;
      padding: 6px 12px; cursor: pointer; font-size: 12px; }
    .btn:hover:not(:disabled) { background: var(--btn-hover); }
    .btn-secondary { background: transparent; border: 1px solid var(--border); color: var(--fg); }
    .btn-secondary:hover:not(:disabled) { background: var(--card-bg); }
    .status { font-size: 12px; color: var(--muted); margin: 8px 0; font-style: italic; }
    .card { background: var(--card-bg); border: 1px solid var(--border); border-radius: 4px; padding: 10px; margin-top: 12px; }
    .card h2 { font-size: 12px; margin: 0 0 6px; }
    .pieces { list-style: none; margin: 0; padding: 0; }
    .pieces li { padding: 3px 0; display: flex; gap: 6px; }
    .pieces li.current { font-weight: 600; }
    .state { width: 1.2em; text-align: center; }
    .choices { display: flex; flex-direction: column; gap: 6px; margin: 8px 0; }
    .choice { text-align: left; width: 100%; }
    .feedback { margin: 8px 0; padding: 6px; border-left: 3px solid var(--border); }
    .feedback.correct { border-color: var(--ok); }
    .feedback.incorrect { border-color: var(--bad); }
    .hint { margin: 8px 0; padding: 6px; border-left: 3px solid var(--btn-bg); }
    .why { margin: 6px 0; padding: 4px 6px; border-left: 2px solid var(--btn-bg); }
    .why b { display: block; font-size: 10px; text-transform: uppercase; opacity: .8; }
    .diff { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px;
      border: 1px solid var(--border); border-radius: 3px; padding: 6px; overflow-x: auto;
      white-space: pre; line-height: 1.4; margin: 8px 0; max-height: 320px; }
    .diff .add { background: var(--diff-add-bg); display: block; }
    .diff .del { background: var(--diff-del-bg); display: block; }
    .undo { margin-top: 12px; padding: 8px; border: 1px solid var(--border); border-radius: 4px;
      display: flex; justify-content: space-between; align-items: center; font-size: 12px; gap: 8px; }
    ul.plain { margin: 4px 0; padding-left: 18px; }
  </style>
</head>
<body>
  <div class="header" role="banner">
    <span class="title">CoachELA Coach</span>
    <span class="badge" id="providerBadge" aria-live="polite"></span>
  </div>

  <section id="startSection" aria-label="Start a guided session">
    <label for="taskInput" class="sr-only">What do you want to build?</label>
    <textarea id="taskInput" placeholder="What do you want to build? e.g. Add input validation to divide()"></textarea>
    <div class="row">
      <label for="modeSelect">Mode</label>
      <select id="modeSelect" aria-describedby="modeHelp">
        <option value="teach">Teach: answer a question before each piece</option>
        <option value="fast">Fast: see each piece with its explanation</option>
      </select>
    </div>
    <p id="modeHelp" class="sr-only">Teach mode asks a question before revealing each piece of code.</p>
    <button id="startBtn" class="btn" style="width:100%">Start guided session</button>
  </section>

  <div id="status" class="status" role="status" aria-live="polite">Describe a change and CoachELA will walk you through it piece by piece.</div>
  <main id="session" aria-label="Guided session"></main>

  <div id="undo" class="undo" hidden>
    <span id="undoMsg"></span>
    <button id="undoBtn" class="btn btn-secondary">Undo</button>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    const $ = (id) => document.getElementById(id);
    const taskInput = $("taskInput"), modeSelect = $("modeSelect"), startBtn = $("startBtn");
    const statusEl = $("status"), sessionEl = $("session"), startSection = $("startSection");
    const undoEl = $("undo"), undoMsg = $("undoMsg"), undoBtn = $("undoBtn");
    let view = null;
    let lastChangeId = null;

    startBtn.addEventListener("click", () => {
      const prompt = taskInput.value.trim();
      if (!prompt) { taskInput.focus(); return; }
      startBtn.disabled = true;
      sessionEl.innerHTML = "";
      vscode.postMessage({ type: "task.start", payload: { prompt, mode: modeSelect.value } });
    });

    undoBtn.addEventListener("click", () => {
      if (lastChangeId) vscode.postMessage({ type: "change.undo", payload: { changeId: lastChangeId } });
    });

    function act(action) {
      if (!view) return;
      for (const b of sessionEl.querySelectorAll("button")) b.disabled = true;
      vscode.postMessage({ type: "guided.action", payload: { sessionId: view.sessionId, action } });
    }

    function el(tag, attrs, children) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === "text") node.textContent = v;
        else if (k === "onclick") node.addEventListener("click", v);
        else node.setAttribute(k, v);
      }
      for (const c of children || []) if (c) node.appendChild(c);
      return node;
    }

    function button(label, onclick, secondary) {
      return el("button", { class: secondary ? "btn btn-secondary" : "btn", text: label, onclick });
    }

    const STATE_ICON = { hidden: "○", questioning: "?", revealed: "◐", applied: "●" };
    const STATE_LABEL = { hidden: "not yet shown", questioning: "question", revealed: "revealed", applied: "applied" };

    function render() {
      sessionEl.innerHTML = "";
      if (!view) return;
      const busy = view.status === "ready" || view.status === "active";
      startSection.hidden = busy;
      startBtn.disabled = false;

      const list = el("ol", { class: "pieces", "aria-label": "Pieces" });
      for (const p of view.pieces) {
        const isCurrent = view.current && view.current.pieceId === p.id;
        list.appendChild(el("li", { class: isCurrent ? "current" : "", "aria-current": isCurrent ? "step" : "false" }, [
          el("span", { class: "state", "aria-hidden": "true", text: STATE_ICON[p.state] || "○" }),
          el("span", { text: p.order + ". " + p.title + " (" + STATE_LABEL[p.state] + ")" }),
        ]));
      }
      sessionEl.appendChild(el("section", { class: "card", "aria-label": "Plan" }, [
        el("h2", { text: view.goal }),
        el("p", { class: "status", text: view.mode === "teach" ? "Teach mode" : "Fast mode" }),
        list,
      ]));

      if (view.message) statusEl.textContent = view.message;

      if (view.status === "ready") {
        statusEl.textContent = view.pieces.length + " piece(s) ready. Nothing has been written to your files yet.";
        sessionEl.appendChild(el("div", { class: "row" }, [
          button("Begin", () => act({ type: "start" })),
          button("Abandon", () => act({ type: "abandon" }), true),
        ]));
      } else if (view.status === "active" && view.current) {
        renderCurrent(view.current);
      } else if (view.status === "complete" && view.summary) {
        const s = view.summary;
        statusEl.textContent = "Session complete.";
        sessionEl.appendChild(el("section", { class: "card", "aria-label": "Summary" }, [
          el("h2", { text: "Done" }),
          el("p", { text: s.applied + " of " + s.total + " pieces applied." }),
          s.questionsAsked > 0 ? el("p", { text: s.correctFirstTry + " of " + s.questionsAsked + " questions answered correctly on the first try." }) : null,
        ]));
      } else if (view.status === "stale") {
        sessionEl.appendChild(el("div", { class: "row" }, [button("Abandon session", () => act({ type: "abandon" }), true)]));
      } else if (view.status === "abandoned") {
        statusEl.textContent = view.message || "Session abandoned. Unapplied code was discarded.";
      }
    }

    function renderCurrent(cur) {
      const card = el("section", { class: "card", "aria-label": "Current piece" }, [
        el("h2", { text: cur.title }),
        el("p", { class: "status", text: cur.file }),
      ]);

      if (cur.feedback) {
        card.appendChild(el("div", { class: "feedback " + cur.feedback.grade, role: "alert" }, [
          el("b", { text: cur.feedback.grade === "correct" ? "Correct. " : cur.feedback.grade === "incorrect" ? "Not quite. " : "" }),
          el("span", { text: cur.feedback.message }),
        ]));
      }

      if (cur.question) {
        card.appendChild(el("p", { id: "qPrompt", text: cur.question.prompt }));
        const choices = el("div", { class: "choices", role: "group", "aria-labelledby": "qPrompt" });
        cur.question.choices.forEach((c, i) => {
          const b = button(String.fromCharCode(65 + i) + ". " + c, () => act({ type: "answer", pieceId: cur.pieceId, choiceIndex: i }), true);
          b.classList.add("choice");
          choices.appendChild(b);
        });
        card.appendChild(choices);
        if (cur.hint) card.appendChild(el("div", { class: "hint" }, [el("b", { text: "Hint: " }), el("span", { text: cur.hint })]));
        const row = el("div", { class: "row" });
        if (cur.level === "L0") row.appendChild(button("Hint", () => act({ type: "hint" }), true));
        row.appendChild(button("Show me", () => act({ type: "reveal" }), true));
        row.appendChild(button("Skip question", () => act({ type: "skip" }), true));
        card.appendChild(row);
      }

      if (cur.reveal) {
        const r = cur.reveal;
        const ws = r.whyStack;
        for (const [label, text] of [["What", ws.what], ["Why", ws.why], ["Why here", ws.whyHere], ["Why not the alternative", ws.whyNot], ["What breaks if changed", ws.whatBreaks]]) {
          if (text) card.appendChild(el("div", { class: "why" }, [el("b", { text: label }), el("span", { text })]));
        }
        const diff = el("div", { class: "diff", tabindex: "0", role: "region", "aria-label": "Code for this piece" });
        for (const line of r.diff.split("\\n")) {
          const cls = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : "";
          diff.appendChild(el("span", { class: cls, text: line + "\\n" }));
        }
        card.appendChild(diff);
        if (r.concepts.length) card.appendChild(el("p", { text: "Concepts: " + r.concepts.join(", ") }));
        if (r.risks.length) card.appendChild(el("ul", { class: "plain", "aria-label": "Risks" }, r.risks.map((t) => el("li", { text: t }))));
        if (r.verification.length) card.appendChild(el("ul", { class: "plain", "aria-label": "How to verify" }, r.verification.map((t) => el("li", { text: t }))));
        card.appendChild(el("div", { class: "row" }, [
          button("Apply to " + cur.file, () => act({ type: "apply", pieceId: cur.pieceId })),
          button("Abandon", () => act({ type: "abandon" }), true),
        ]));
        statusEl.textContent = "Review the piece, then apply it.";
      } else {
        statusEl.textContent = "Answer to reveal the code for this piece.";
      }
      sessionEl.appendChild(card);
      const first = card.querySelector("button");
      if (first) first.focus();
    }

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg) return;
      switch (msg.type) {
        case "guided.session":
          view = msg.payload.view;
          render();
          break;
        case "guided.progress":
        case "state.updated":
          statusEl.textContent = msg.payload.stage || msg.payload.state;
          break;
        case "change.applied":
          lastChangeId = msg.payload.changeId;
          undoMsg.textContent = "Applied: " + msg.payload.summary;
          undoEl.hidden = !msg.payload.canUndo;
          break;
        case "change.reverted":
          undoEl.hidden = true;
          statusEl.textContent = msg.payload.message;
          break;
        case "settings.status":
          $("providerBadge").textContent = msg.payload.activeModel;
          break;
        case "error":
          startBtn.disabled = false;
          if (view) render();
          statusEl.textContent = "Error: " + msg.payload.message;
          break;
      }
    });
  </script>
</body>
</html>`;
  }
}

function defaultRevealMode(): RevealMode {
  return vscode.workspace.getConfiguration("coachela").get<RevealMode>("revealMode", "teach") === "fast" ? "fast" : "teach";
}
