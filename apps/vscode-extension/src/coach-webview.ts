import * as vscode from "vscode";
import { CoachCommands } from "@codedrona/contracts";
import type {
  GuidedAction,
  GuidedSessionView,
  HostNotification,
  RevealMode,
  WebviewAction,
} from "@codedrona/contracts";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";
import type { SavedSessionInfo } from "./session-store.js";

/** Host side of a guided reveal session (06-guided-reveal-spec.md, R1). */
export interface GuidedController {
  /** Generates and stages a solution. Resolves to the session view, or a reason it could not start. */
  start(prompt: string, mode: RevealMode): Promise<{ view: GuidedSessionView } | { reason: string }>;
  act(sessionId: string, action: GuidedAction): Promise<GuidedSessionView>;
  /** The latest view of a session, whichever surface (sidebar or chat) last acted on it. */
  view(sessionId: string): GuidedSessionView | undefined;
  /** Saved sessions that can be resumed, newest first (spec §13 P1). */
  saved(): SavedSessionInfo[];
  resume(sessionId: string): Promise<{ view: GuidedSessionView } | { reason: string }>;
  /** Write it myself: opens (or focuses) the scratch editor for the current piece. */
  writeMyself(sessionId: string, pieceId: string): Promise<void>;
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
    this._sendSaved();
  }

  private _sendSaved(): void {
    this.post({ type: "guided.saved", payload: { count: this._guided.saved().length } });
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
    const provider = vscode.workspace.getConfiguration("coachela").get<string>("provider", "auto");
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
        this._sendSaved();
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
          this._sendSaved();
          break;
        }

        case "guided.writeMyself":
          await this._guided.writeMyself(action.payload.sessionId, action.payload.pieceId);
          break;

        case "session.resume":
          await vscode.commands.executeCommand(CoachCommands.RESUME_SESSION);
          this._sendSaved();
          break;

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
    input[type=text] { width: 100%; box-sizing: border-box; background: var(--card-bg); color: var(--fg);
      border: 1px solid var(--border); border-radius: 4px; padding: 5px 6px; font-family: inherit; margin: 4px 0; }
    .code-input { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
    .order { list-style: none; margin: 8px 0; padding: 0; }
    .order li { display: flex; align-items: center; gap: 6px; padding: 4px 0; border-bottom: 1px solid var(--border); }
    .order li span { flex: 1; }
    .order .btn { padding: 2px 8px; }
    .feedback.partial { border-color: var(--vscode-editorWarning-foreground, #cca700); }
    .goal { margin: 8px 0; padding: 6px 8px; border-left: 3px solid var(--btn-bg); font-weight: 600; }
    .tag { font-size: 10px; padding: 1px 5px; border: 1px solid var(--border); border-radius: 8px; margin-left: 4px; }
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
        <option value="build">Build: you write each step, CoachELA guides and checks</option>
        <option value="fast">Fast: CoachELA shows each piece with its explanation</option>
      </select>
    </div>
    <p id="modeHelp" class="sr-only">Build mode: you write every step yourself in your own file; CoachELA gives the goal, asks questions, checks your code, and helps only when you ask. Fast mode: CoachELA reveals and applies each piece.</p>
    <button id="startBtn" class="btn" style="width:100%">Start guided session</button>
    <button id="resumeBtn" class="btn btn-secondary" style="width:100%;margin-top:6px" hidden>Resume a saved session…</button>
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
    const undoEl = $("undo"), undoMsg = $("undoMsg"), undoBtn = $("undoBtn"), resumeBtn = $("resumeBtn");
    resumeBtn.addEventListener("click", () => vscode.postMessage({ type: "session.resume" }));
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

    const MODE_LABEL = { teach: "Teach mode", balanced: "Balanced mode", fast: "Fast mode" };
    const STATE_ICON = { hidden: "○", questioning: "?", revealed: "◐", applied: "●" };
    const STATE_LABEL = { hidden: "not yet shown", questioning: "question", revealed: "revealed", applied: "applied" };
    const OUTCOME_ICON = { built: "★", "built-with-help": "✓", shown: "◐", skipped: "–" };
    const OUTCOME_LABEL = { built: "built by you", "built-with-help": "built with help", shown: "shown", skipped: "skipped" };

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
          el("span", { class: "state", "aria-hidden": "true", text: (p.outcome && OUTCOME_ICON[p.outcome]) || STATE_ICON[p.state] || "○" }),
          el("span", { text: p.order + ". " + p.title + " (" + ((p.outcome && OUTCOME_LABEL[p.outcome]) || (view.mode === "build" && p.state === "questioning" ? "in progress" : STATE_LABEL[p.state])) + ")" }),
          p.checkpoint ? el("span", { class: "tag", text: "checkpoint", title: "The project should build after this piece" }) : null,
        ]));
      }
      sessionEl.appendChild(el("section", { class: "card", "aria-label": "Plan" }, [
        el("h2", { text: view.goal }),
        el("p", { class: "status", text: MODE_LABEL[view.mode] || view.mode }),
        list,
      ]));

      if (view.message) statusEl.textContent = view.message;

      if (view.verification) {
        renderVerification(view.verification);
      } else if (view.status === "ready") {
        if (!view.message) statusEl.textContent = view.mode === "build"
          ? view.pieces.length + " step(s) planned. You will write each one yourself."
          : view.pieces.length + " piece(s) ready. Nothing has been written to your files yet.";
        if (view.probes && (view.probes.status === "needs-approval" || view.probes.status === "running")) {
          sessionEl.appendChild(el("section", { class: "card", "aria-label": "Checks" }, [
            el("h2", { text: "Checking your code" }),
            el("p", { text: "To check " + view.probes.steps + " step(s) by behavior, CoachELA runs a few calls on its hidden solution and then on your code, in a temporary folder outside your workspace. Any version that behaves the same passes. This runs code on your machine." }),
            view.probes.status === "running" ? el("p", { text: "Preparing checks…" }) : el("div", { class: "row" }, [
              button("Allow checks to run code", () => { statusEl.textContent = "Preparing checks…"; act({ type: "allow-probes" }); }, true),
              button("Compare text only", () => act({ type: "decline-probes" }), true),
            ]),
          ]));
        }
        const k = view.keyCheck;
        if (k && k.status !== "done") {
          sessionEl.appendChild(el("section", { class: "card", "aria-label": "Answer keys" }, [
            el("h2", { text: "Answer keys" }),
            el("p", { text: k.count + " question(s) have answers CoachELA can confirm by running them. This runs code from the hidden solution on your machine, in a temporary folder outside your workspace. Unchecked answers are labelled 'not executed'." }),
            k.status === "running" ? el("p", { text: "Checking…" }) : el("div", { class: "row" }, [
              button("Check answer keys", () => { statusEl.textContent = "Checking answer keys…"; act({ type: "check-keys" }); }, true),
            ]),
          ]));
        }
        sessionEl.appendChild(el("div", { class: "row" }, [
          button("Begin", () => act({ type: "start" })),
          button("Abandon", () => act({ type: "abandon" }), true),
        ]));
      } else if (view.status === "active" && view.build) {
        renderBuild(view.build);
      } else if (view.status === "active" && view.current) {
        renderCurrent(view.current);
      } else if (view.status === "complete" && view.summary) {
        const s = view.summary;
        statusEl.textContent = "Session complete.";
        sessionEl.appendChild(el("section", { class: "card", "aria-label": "Summary" }, [
          el("h2", { text: "Done" }),
          el("p", { text: s.applied + " of " + s.total + " pieces applied." }),
          s.built !== undefined ? el("p", { text: s.built + " step(s) built by you, " + s.builtWithHelp + " with help, " + s.shown + " shown." }) : null,
          s.linesTotal ? el("p", { text: "You wrote about " + s.linesWritten + " of " + s.linesTotal + " changed lines yourself." }) : null,
          s.questionsAsked > 0 ? el("p", { text: s.correctFirstTry + " of " + s.questionsAsked + " questions answered correctly on the first try." }) : null,
        ]));
      } else if (view.status === "stale") {
        sessionEl.appendChild(el("div", { class: "row" }, [
          button("Regenerate remaining pieces", () => { statusEl.textContent = "Regenerating from your current code…"; act({ type: "regenerate" }); }),
          button("Abandon session", () => act({ type: "abandon" }), true),
        ]));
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
        const f = cur.feedback;
        const box = el("div", { class: "feedback " + f.grade, role: "alert" }, [el("span", { text: f.message })]);
        if (f.disputable) {
          box.appendChild(el("div", { class: "row" }, [
            button("I think my answer was right", () => act({ type: "dispute", pieceId: cur.pieceId }), true),
          ]));
        }
        card.appendChild(box);
      }

      const answer = (a) => act({ type: "answer", pieceId: cur.pieceId, answer: a });

      if (cur.question) renderQuestion(card, cur.question, answer);
      renderCurrentRest(card, cur, answer);
    }

    function renderQuestion(card, q, answer) {
      {
        card.appendChild(el("p", { id: "qPrompt", text: q.prompt }));
        if (q.type === "predict-choice" || q.type === "locate") {
          const choices = el("div", { class: "choices", role: "group", "aria-labelledby": "qPrompt" });
          q.choices.forEach((c, i) => {
            const b = button(String.fromCharCode(65 + i) + ". " + c, () => answer({ kind: "choice", index: i }), true);
            b.classList.add("choice");
            choices.appendChild(b);
          });
          card.appendChild(choices);
        } else if (q.type === "order") {
          card.appendChild(orderInput(q.items, (order) => answer({ kind: "order", order })));
        } else {
          const multi = q.type === "explain";
          const input = el(multi ? "textarea" : "input", multi ? { "aria-labelledby": "qPrompt" } : { type: "text", "aria-labelledby": "qPrompt" });
          card.appendChild(input);
          card.appendChild(el("div", { class: "row" }, [button("Submit answer", () => {
            if (input.value.trim()) answer({ kind: "text", text: input.value });
            else input.focus();
          })]));
        }
      }
    }

    function renderCurrentRest(card, cur, answer) {

      if (cur.skeleton) {
        card.appendChild(el("p", { text: "Here is the shape of the code, with the bodies hidden:" }));
        card.appendChild(el("div", { class: "diff", tabindex: "0", role: "region", "aria-label": "Skeleton of this piece", text: cur.skeleton }));
      }

      if (cur.fillIn) {
        card.appendChild(el("p", { id: "fillPrompt", text: "Fill in the " + cur.fillIn.blanks + " missing line(s):" }));
        const box = el("div", { class: "diff", role: "group", "aria-labelledby": "fillPrompt" });
        const inputs = [];
        for (const line of cur.fillIn.lines) {
          if (line.trim() === "____") {
            const input = el("input", { type: "text", class: "code-input", "aria-label": "Missing line " + (inputs.length + 1) });
            inputs.push(input);
            box.appendChild(input);
          } else {
            box.appendChild(el("span", { text: line + "\\n" }));
          }
        }
        card.appendChild(box);
        card.appendChild(el("div", { class: "row" }, [button("Check my lines", () => answer({ kind: "blanks", values: inputs.map((i) => i.value) }))]));
      }

      if (!cur.reveal) {
        if (cur.hint) card.appendChild(el("div", { class: "hint" }, [el("b", { text: "Hint: " }), el("span", { text: cur.hint })]));
        const row = el("div", { class: "row" });
        if (cur.question && (cur.level === "L0" || cur.level === "L1" || cur.level === "L2")) {
          row.appendChild(button(cur.level === "L0" ? "Hint" : "More help", () => act({ type: "hint", pieceId: cur.pieceId }), true));
        }
        row.appendChild(button("Show me", () => act({ type: "reveal", pieceId: cur.pieceId }), true));
        row.appendChild(button("Skip question", () => act({ type: "skip", pieceId: cur.pieceId }), true));
        card.appendChild(row);
        if (cur.canWriteMyself) card.appendChild(writeMyselfRow(cur, "Write it myself"));
      }

      if (cur.reveal) {
        appendReveal(card, cur.reveal, "Code for this piece");
        card.appendChild(el("div", { class: "row" }, [
          cur.ownVersionPassed ? button("Apply my version", () => act({ type: "apply-own", pieceId: cur.pieceId })) : null,
          button(cur.ownVersionPassed ? "Apply CoachELA's version" : "Apply to " + cur.file, () => act({ type: "apply", pieceId: cur.pieceId }), cur.ownVersionPassed),
          button("Abandon", () => act({ type: "abandon" }), true),
        ]));
        if (cur.canWriteMyself) card.appendChild(writeMyselfRow(cur, "Open my version"));
        if (!view.message) statusEl.textContent = cur.ownVersionPassed ? "Compare the two versions, then apply one." : "Review the piece, then apply it.";
      } else {
        statusEl.textContent = "Answer to reveal the code for this piece.";
      }
      sessionEl.appendChild(card);
      const first = card.querySelector("input, textarea, button");
      if (first) first.focus();
    }

    function appendReveal(card, r, label) {
      const ws = r.whyStack;
      for (const [name, text] of [["What", ws.what], ["Why", ws.why], ["Why here", ws.whyHere], ["Why not the alternative", ws.whyNot], ["What breaks if changed", ws.whatBreaks]]) {
        if (text) card.appendChild(el("div", { class: "why" }, [el("b", { text: name }), el("span", { text })]));
      }
      const diff = el("div", { class: "diff", tabindex: "0", role: "region", "aria-label": label });
      for (const line of r.diff.split("\\n")) {
        const cls = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : "";
        diff.appendChild(el("span", { class: cls, text: line + "\\n" }));
      }
      card.appendChild(diff);
      if (r.concepts.length) card.appendChild(el("p", { text: "Concepts: " + r.concepts.join(", ") }));
      if (r.risks.length) card.appendChild(el("ul", { class: "plain", "aria-label": "Risks" }, r.risks.map((t) => el("li", { text: t }))));
      if (r.verification.length) card.appendChild(el("ul", { class: "plain", "aria-label": "How to verify" }, r.verification.map((t) => el("li", { text: t }))));
    }

    /** Build mode (07-guided-build-spec.md): the learner writes; this card guides and checks. */
    function renderBuild(step) {
      const order = (view.pieces.find((p) => p.id === step.pieceId) || {}).order;
      const card = el("section", { class: "card", "aria-label": "Current step" }, [
        el("h2", { text: "Step " + order + " of " + view.pieces.length + ": " + step.title }),
        el("p", { class: "status", text: step.file + (step.line !== undefined ? ", near line " + (step.line + 1) : "") }),
        el("div", { class: "goal" }, [el("span", { text: "Goal: " + step.goal })]),
      ]);
      if (step.interface.length) {
        card.appendChild(el("p", { text: "Your code must provide (other code relies on these names):" }));
        card.appendChild(el("div", { class: "diff", text: step.interface.join("\\n") }));
      }
      if (step.feedback && step.phase !== "done") {
        card.appendChild(el("div", { class: "feedback " + step.feedback.grade, role: "alert" }, [el("span", { text: step.feedback.message })]));
      }
      const id = step.pieceId;

      if (step.phase === "priming") {
        if (step.question) renderQuestion(card, step.question, (a) => act({ type: "answer", pieceId: id, answer: a }));
        if (step.hint) card.appendChild(el("div", { class: "hint" }, [el("b", { text: "Hint: " }), el("span", { text: step.hint })]));
        card.appendChild(el("div", { class: "row" }, [button("Skip question", () => act({ type: "skip", pieceId: id }), true)]));
        statusEl.textContent = "Think it through first, then you will write it.";
      } else if (step.phase === "writing") {
        if (step.check && step.check.verdict === "not-yet") {
          const box = el("div", { class: "feedback incorrect", role: "alert" }, [el("span", { text: step.check.message })]);
          if (step.check.canMarkBuilt) box.appendChild(el("div", { class: "row" }, [button("Mark as built", () => act({ type: "mark-built", pieceId: id }), true)]));
          card.appendChild(box);
        }
        if (step.hint) card.appendChild(el("div", { class: "hint" }, [el("b", { text: "Hint: " }), el("span", { text: step.hint })]));
        if (step.concept) card.appendChild(el("div", { class: "hint" }, [el("b", { text: "Concept: " + step.concept.name + ". " }), el("span", { text: step.concept.idea })]));
        if (step.skeleton) {
          card.appendChild(el("p", { text: "The shape of the code, bodies hidden. Type it in your file and fill in the bodies:" }));
          card.appendChild(el("div", { class: "diff", tabindex: "0", role: "region", "aria-label": "Skeleton of this step", text: step.skeleton }));
        }
        if (step.fillIn) {
          card.appendChild(el("p", { text: "Type this into your file, writing the " + step.fillIn.blanks + " line(s) marked ____ yourself:" }));
          card.appendChild(el("div", { class: "diff", tabindex: "0", role: "region", "aria-label": "Fill-in for this step", text: step.fillIn.lines.join("\\n") }));
        }
        if (step.reveal) {
          appendReveal(card, step.reveal, "CoachELA's version of this step");
          card.appendChild(el("div", { class: "row" }, [button("Insert for me (counts as shown)", () => act({ type: "insert", pieceId: id }), true)]));
        }
        const row = el("div", { class: "row" }, [button("Check", () => { statusEl.textContent = "Checking your code…"; act({ type: "check", pieceId: id }); })]);
        if (step.help !== "H5") row.appendChild(button("I'm stuck", () => act({ type: "stuck", pieceId: id }), true));
        if (step.help !== "H5") row.appendChild(button("Show me", () => act({ type: "reveal", pieceId: id }), true));
        row.appendChild(button("Skip step", () => act({ type: "skip", pieceId: id }), true));
        card.appendChild(row);
        if (!view.message) statusEl.textContent = "Write it in " + step.file + " at the marked line, then Check.";
      } else {
        if (step.check) card.appendChild(el("div", { class: "feedback correct", role: "status" }, [el("span", { text: step.check.message })]));
        if (step.reveal) {
          card.appendChild(el("p", { text: "CoachELA's version, to compare with yours:" }));
          appendReveal(card, step.reveal, "CoachELA's version of this step");
        }
        card.appendChild(el("div", { class: "row" }, [button("Next step", () => act({ type: "next", pieceId: id }))]));
        statusEl.textContent = step.outcome === "built" ? "You built it." : "Step done.";
      }
      sessionEl.appendChild(card);
      const first = card.querySelector("input, textarea, button");
      if (first) first.focus();
    }

    /** Write it myself: open the scratch editor, then check the version written there. */
    function writeMyselfRow(cur, openLabel) {
      return el("div", { class: "row", role: "group", "aria-label": "Write it myself" }, [
        button(openLabel, () => vscode.postMessage({ type: "guided.writeMyself", payload: { sessionId: view.sessionId, pieceId: cur.pieceId } }), true),
        button("Check my version", () => { statusEl.textContent = "Checking your version…"; act({ type: "submit-own", pieceId: cur.pieceId }); }, true),
      ]);
    }

    /** Steps with ↑/↓ buttons; every move is a labelled, focusable button. */
    function orderInput(items, onSubmit) {
      let order = items.map((_, i) => i);
      const wrap = el("div");
      const list = el("ol", { class: "order", "aria-label": "Steps, first to last" });
      const draw = (focusIndex, dir) => {
        list.innerHTML = "";
        order.forEach((itemIndex, pos) => {
          const upBtn = button("↑", () => move(pos, -1), true);
          const downBtn = button("↓", () => move(pos, 1), true);
          upBtn.setAttribute("aria-label", "Move up: " + items[itemIndex]);
          downBtn.setAttribute("aria-label", "Move down: " + items[itemIndex]);
          upBtn.disabled = pos === 0;
          downBtn.disabled = pos === order.length - 1;
          list.appendChild(el("li", {}, [el("span", { text: (pos + 1) + ". " + items[itemIndex] }), upBtn, downBtn]));
          if (pos === focusIndex) (dir < 0 ? (pos === 0 ? downBtn : upBtn) : (pos === order.length - 1 ? upBtn : downBtn)).focus();
        });
      };
      const move = (pos, dir) => {
        const to = pos + dir;
        if (to < 0 || to >= order.length) return;
        [order[pos], order[to]] = [order[to], order[pos]];
        draw(to, dir);
      };
      draw(-1, 0);
      wrap.appendChild(list);
      wrap.appendChild(el("div", { class: "row" }, [button("Submit order", () => onSubmit(order.slice()))]));
      return wrap;
    }

    function renderVerification(v) {
      const own = v.kind === "own-code";
      const buildCheck = v.kind === "build";
      const card = el("section", { class: "card", "aria-label": own ? "Trial run of your version" : buildCheck ? "Check your step" : "Checkpoint verification" }, [el("h2", { text: own ? "Your version" : buildCheck ? "Check your step" : "Checkpoint" })]);
      if (v.status === "awaiting-approval") {
        card.appendChild(el("p", { text: own
          ? "Your version differs from CoachELA's. Run this command with your version in place? CoachELA writes it to the file, runs the command, then restores the file."
          : buildCheck
            ? "CoachELA has no quick checks for this step. Run this command on your files to check it?"
            : "The project should build and pass its tests now. Run this command in the workspace?" }));
        card.appendChild(el("div", { class: "diff", text: v.command }));
        card.appendChild(el("div", { class: "row" }, [
          button("Run it", () => { statusEl.textContent = "Running " + v.command + "…"; act({ type: "verify" }); }),
          button(own || buildCheck ? "Cancel" : "Skip verification", () => act({ type: "skip-verify" }), true),
        ]));
      } else if (v.status === "running") {
        card.appendChild(el("p", { text: "Running " + v.command + "…" }));
      } else if (v.status === "failed") {
        card.appendChild(el("p", { text: "The command failed. Its output:" }));
        card.appendChild(el("div", { class: "diff", tabindex: "0", role: "region", "aria-label": "Command output", text: v.output || "(no output)" }));
        card.appendChild(el("div", { class: "row" }, [
          button("Run again", () => { statusEl.textContent = "Running " + v.command + "…"; act({ type: "verify" }); }),
          button("Continue without verifying", () => act({ type: "skip-verify" }), true),
          button("Abandon", () => act({ type: "abandon" }), true),
        ]));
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
        case "guided.saved":
          resumeBtn.hidden = msg.payload.count === 0;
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

export function defaultRevealMode(): RevealMode {
  // `teach` and `balanced` (before Build mode) are read as `build`: their question rule lives on in it.
  const mode = vscode.workspace.getConfiguration("coachela").get<string>("revealMode", "build");
  return mode === "fast" ? "fast" : "build";
}
