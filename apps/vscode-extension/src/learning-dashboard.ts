import * as vscode from "vscode";
import type { HostNotification, WebviewAction } from "@codedrona/contracts";
import {
  LearningStateEngine,
  PredictionEngine,
  type PredictionQuestion,
} from "@codedrona/knowledge-engine";

/**
 * LearningDashboardProvider renders the Learning Progress dashboard as a
 * secondary webview panel in the CodeDrona sidebar. It drives the M3
 * prediction interaction loop:
 *
 *   1. User approves a diff block → CoachWebview triggers prediction
 *   2. This panel renders the question and captures the answer
 *   3. Answer is evaluated, event recorded, dashboard snapshot refreshed
 *
 * The provider also handles confidence self-reporting and review-queue
 * navigation.
 */
export class LearningDashboardProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "codedrona.learningDashboard";
  private _view?: vscode.WebviewView;
  private _pendingQuestions = new Map<string, PredictionQuestion>();

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _learningEngine: LearningStateEngine,
    private readonly _predictionEngine: PredictionEngine,
    private readonly _workspaceId: string = "default-workspace",
    private readonly _userId: string = "default-user"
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

    webviewView.webview.html = this._getHtml();

    webviewView.webview.onDidReceiveMessage(async (action: WebviewAction) => {
      await this._handleAction(action);
    });

    // Send initial dashboard snapshot
    this._sendDashboard();
  }

  /**
   * Called externally by CoachWebviewProvider after a diff block is applied.
   * Generates a prediction question from the block's contract and sends it
   * to the dashboard webview.
   */
  public triggerPrediction(contract: import("@codedrona/contracts").ExplainabilityContract): void {
    const questions = this._predictionEngine.generateQuestions(contract);
    if (questions.length === 0) return;

    // Ask the first (most pedagogically valuable) question
    const q = questions[0];
    this._pendingQuestions.set(q.id, q);

    this._postMessage({
      type: "prediction.question",
      payload: {
        questionId: q.id,
        blockId: q.blockId,
        conceptId: q.conceptId,
        question: q.question,
        kind: q.kind,
        difficulty: q.difficulty,
        hint: q.hint,
      },
    });
  }

  private async _handleAction(action: WebviewAction): Promise<void> {
    try {
      switch (action.type) {
        case "prediction.answer": {
          const question = this._pendingQuestions.get(action.payload.questionId);
          if (!question) return;

          const result = this._predictionEngine.evaluateAnswer(question, action.payload.answer);
          this._pendingQuestions.delete(action.payload.questionId);

          // Record learning events based on the answer
          const now = new Date().toISOString();

          this._learningEngine.recordEvent({
            id: `evt-pred-${Date.now()}`,
            workspaceId: this._workspaceId,
            userId: this._userId,
            conceptId: result.conceptId,
            kind: "predicted",
            payload: { correct: result.isCorrect, questionKind: question.kind },
            timestamp: now,
          });

          if (result.misconception) {
            this._learningEngine.recordEvent({
              id: `evt-misc-${Date.now()}`,
              workspaceId: this._workspaceId,
              userId: this._userId,
              conceptId: result.conceptId,
              kind: "misconception-detected",
              payload: { description: result.misconception },
              timestamp: now,
            });
          }

          // Send feedback to webview
          this._postMessage({
            type: "prediction.feedback",
            payload: {
              questionId: result.questionId,
              isCorrect: result.isCorrect,
              feedback: result.feedback,
              misconception: result.misconception,
            },
          });

          // Refresh dashboard
          this._sendDashboard();
          break;
        }

        case "confidence.rate": {
          this._learningEngine.recordConfidence(
            this._workspaceId,
            this._userId,
            action.payload.conceptId,
            action.payload.rating
          );
          this._sendDashboard();
          break;
        }

        case "dashboard.request": {
          this._sendDashboard();
          break;
        }

        case "review.start": {
          // Mark concept as seen again for review
          this._learningEngine.recordEvent({
            id: `evt-review-${Date.now()}`,
            workspaceId: this._workspaceId,
            userId: this._userId,
            conceptId: action.payload.conceptId,
            kind: "recalled",
            payload: { source: "review-queue" },
            timestamp: new Date().toISOString(),
          });
          this._sendDashboard();
          vscode.window.showInformationMessage(
            `CodeDrona: Reviewing concept "${action.payload.conceptId}".`
          );
          break;
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this._postMessage({ type: "error", payload: { message: msg } });
    }
  }

  private _sendDashboard(): void {
    const snapshot = this._learningEngine.getDashboard(
      this._workspaceId,
      this._userId
    );

    this._postMessage({
      type: "dashboard.snapshot",
      payload: {
        totalConcepts: snapshot.totalConcepts,
        averageMastery: snapshot.averageMastery,
        conceptsMastered: snapshot.conceptsMastered,
        conceptsInProgress: snapshot.conceptsInProgress,
        conceptsNeedingReview: snapshot.conceptsNeedingReview,
        misconceptionCount: snapshot.misconceptionCount,
        concepts: snapshot.concepts.map((c) => ({
          conceptId: c.conceptId,
          name: c.name,
          mastery: c.mastery,
          exposure: c.exposure,
          misconceptionCount: c.misconceptionCount,
          needsReview: c.needsReview,
          lastUpdated: c.lastUpdated,
          prerequisiteIds: c.prerequisiteIds,
        })),
      },
    });
  }

  private _postMessage(notification: HostNotification): void {
    if (this._view) {
      this._view.webview.postMessage(notification);
    }
  }

  private _getHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CodeDrona Learning Dashboard</title>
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
      --accent-green: #2ea043;
      --accent-amber: #d29922;
      --accent-red: #f85149;
    }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto);
      padding: 12px; margin: 0;
      color: var(--fg); background: var(--bg);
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
    button:disabled, [aria-disabled="true"] { cursor: not-allowed; opacity: .6; }
    .header {
      display: flex; justify-content: space-between; align-items: center;
      margin-bottom: 12px; padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }
    .title { font-weight: 600; font-size: 13px; text-transform: uppercase; letter-spacing: .05em; }
    .btn {
      background: var(--btn-bg); color: var(--btn-fg); border: none;
      border-radius: 3px; padding: 6px 12px; cursor: pointer;
      font-weight: 500; font-size: 12px; display: inline-flex;
      align-items: center; gap: 6px;
    }
    .btn:hover { background: var(--btn-hover); }
    .btn-sm { padding: 3px 8px; font-size: 11px; }

    /* Stats grid */
    .stats {
      display: grid; grid-template-columns: 1fr 1fr;
      gap: 8px; margin-bottom: 14px;
    }
    .stat-card {
      background: var(--card-bg); border: 1px solid var(--border);
      border-radius: 6px; padding: 10px; text-align: center;
    }
    .stat-value { font-size: 22px; font-weight: 700; line-height: 1.2; }
    .stat-label { font-size: 10px; text-transform: uppercase; opacity: .7; margin-top: 2px; }
    .stat-green { color: var(--accent-green); }
    .stat-amber { color: var(--accent-amber); }
    .stat-red { color: var(--accent-red); }

    /* Mastery progress bar */
    .mastery-bar-bg {
      width: 100%; height: 8px; background: #333; border-radius: 4px;
      margin: 10px 0 6px; overflow: hidden;
    }
    .mastery-bar-fill {
      height: 100%; border-radius: 4px; transition: width .4s ease;
    }
    .mastery-label { font-size: 11px; opacity: .8; }

    /* Concept list */
    .concept-list { margin-top: 12px; }
    .concept-item {
      background: var(--card-bg); border: 1px solid var(--border);
      border-radius: 4px; padding: 8px 10px; margin-bottom: 6px;
      display: flex; justify-content: space-between; align-items: center;
    }
    .concept-name { font-weight: 500; font-size: 12px; flex: 1; }
    .concept-mastery { font-size: 11px; font-weight: 600; min-width: 38px; text-align: right; margin-right: 8px; }
    .review-badge {
      font-size: 9px; padding: 2px 5px; border-radius: 8px;
      background: rgba(210, 153, 34, .2); color: var(--accent-amber);
      font-weight: 600; text-transform: uppercase;
    }

    /* Prediction challenge card */
    .prediction-card {
      background: var(--card-bg); border: 2px solid var(--btn-bg);
      border-radius: 6px; padding: 12px; margin-bottom: 14px;
    }
    .prediction-card.hidden { display: none; }
    .prediction-q { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
    .prediction-meta { font-size: 10px; opacity: .7; margin-bottom: 8px; }
    .prediction-hint {
      font-size: 11px; font-style: italic; opacity: .65;
      margin-bottom: 8px; padding: 4px 6px;
      border-left: 2px solid var(--btn-bg); background: rgba(255,255,255,.03);
    }
    .prediction-input {
      width: 100%; box-sizing: border-box;
      background: var(--bg); color: var(--fg);
      border: 1px solid var(--border); border-radius: 4px;
      padding: 8px; font-family: inherit;
      resize: vertical; min-height: 48px; margin-bottom: 8px;
    }
    .feedback-card {
      border-radius: 4px; padding: 8px; margin-top: 8px;
      font-size: 12px; line-height: 1.4;
    }
    .feedback-correct { background: rgba(46,160,67,.12); border: 1px solid rgba(46,160,67,.3); }
    .feedback-incorrect { background: rgba(248,81,73,.1); border: 1px solid rgba(248,81,73,.3); }

    .empty-state { text-align: center; padding: 24px 0; opacity: .6; font-style: italic; font-size: 12px; }
  </style>
</head>
<body>
  <div class="header" role="banner">
    <span class="title">Learning Dashboard</span>
    <button class="btn btn-sm" id="refreshBtn" aria-label="Refresh dashboard">Refresh</button>
  </div>

  <!-- Prediction Challenge Section -->
  <section id="predictionCard" class="prediction-card hidden" aria-label="Prediction challenge" aria-live="polite">
    <div class="prediction-q" id="predQuestion" role="heading" aria-level="3"></div>
    <div class="prediction-meta" id="predMeta" aria-live="off"></div>
    <div class="prediction-hint hidden" id="predHint" aria-live="off"></div>
    <label for="predInput" class="sr-only">Your prediction answer</label>
    <textarea id="predInput" class="prediction-input"
      placeholder="Type your prediction..."
      aria-label="Prediction answer" aria-multiline="true" aria-required="true"></textarea>
    <button id="predSubmitBtn" class="btn" style="width:100%" aria-label="Submit prediction answer">Submit Prediction</button>
    <div id="predFeedback" class="feedback-card hidden" role="alert" aria-live="assertive"></div>
  </section>

  <!-- Overview Stats -->
  <section class="stats" id="statsGrid" aria-label="Learning overview statistics">
    <div class="stat-card" role="figure" aria-label="Concepts mastered">
      <div class="stat-value stat-green" id="statMastered" aria-live="polite">0</div>
      <div class="stat-label">Mastered</div>
    </div>
    <div class="stat-card" role="figure" aria-label="Concepts in progress">
      <div class="stat-value stat-amber" id="statInProgress" aria-live="polite">0</div>
      <div class="stat-label">In Progress</div>
    </div>
    <div class="stat-card" role="figure" aria-label="Concepts needing review">
      <div class="stat-value stat-red" id="statReview" aria-live="polite">0</div>
      <div class="stat-label">Need Review</div>
    </div>
    <div class="stat-card" role="figure" aria-label="Active misconceptions">
      <div class="stat-value" id="statMisconceptions" aria-live="polite">0</div>
      <div class="stat-label">Misconceptions</div>
    </div>
  </section>

  <!-- Average mastery bar -->
  <div class="mastery-label" id="masteryLabel">Overall Mastery: <strong id="masteryPercent" aria-live="polite">0%</strong></div>
  <div class="mastery-bar-bg" role="progressbar" aria-valuenow="0" aria-valuemin="0" aria-valuemax="100"
    aria-labelledby="masteryLabel" id="masteryBar">
    <div class="mastery-bar-fill" id="masteryFill" style="width:0%;background:var(--accent-amber);"></div>
  </div>

  <!-- Concept list -->
  <section class="concept-list" id="conceptList" aria-label="Tracked concepts" aria-live="polite">
    <div class="empty-state">No concepts tracked yet. Approve a diff block to begin learning.</div>
  </section>

  <script>
    const vscode = acquireVsCodeApi();
    let pendingQuestionId = null;
    let pendingBlockId = null;
    let pendingConceptId = null;

    const els = {
      refreshBtn: document.getElementById("refreshBtn"),
      predCard: document.getElementById("predictionCard"),
      predQ: document.getElementById("predQuestion"),
      predMeta: document.getElementById("predMeta"),
      predHint: document.getElementById("predHint"),
      predInput: document.getElementById("predInput"),
      predSubmit: document.getElementById("predSubmitBtn"),
      predFeedback: document.getElementById("predFeedback"),
      statMastered: document.getElementById("statMastered"),
      statInProgress: document.getElementById("statInProgress"),
      statReview: document.getElementById("statReview"),
      statMisconceptions: document.getElementById("statMisconceptions"),
      masteryPercent: document.getElementById("masteryPercent"),
      masteryFill: document.getElementById("masteryFill"),
      conceptList: document.getElementById("conceptList"),
    };

    els.refreshBtn.addEventListener("click", () => {
      vscode.postMessage({ type: "dashboard.request" });
    });

    els.predSubmit.addEventListener("click", () => {
      const answer = els.predInput.value.trim();
      if (!answer || !pendingQuestionId) return;
      els.predSubmit.disabled = true;
      els.predSubmit.textContent = "Evaluating...";
      vscode.postMessage({
        type: "prediction.answer",
        payload: {
          questionId: pendingQuestionId,
          blockId: pendingBlockId,
          conceptId: pendingConceptId,
          answer
        }
      });
    });

    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg) return;

      switch (msg.type) {
        case "prediction.question": {
          pendingQuestionId = msg.payload.questionId;
          pendingBlockId = msg.payload.blockId;
          pendingConceptId = msg.payload.conceptId;
          els.predQ.textContent = msg.payload.question;
          els.predMeta.textContent = msg.payload.kind + " • " + msg.payload.difficulty;
          if (msg.payload.hint) {
            els.predHint.textContent = msg.payload.hint;
            els.predHint.classList.remove("hidden");
          } else {
            els.predHint.classList.add("hidden");
          }
          els.predInput.value = "";
          els.predSubmit.disabled = false;
          els.predSubmit.textContent = "Submit Prediction";
          els.predFeedback.classList.add("hidden");
          els.predCard.classList.remove("hidden");
          break;
        }

        case "prediction.feedback": {
          els.predFeedback.classList.remove("hidden", "feedback-correct", "feedback-incorrect");
          els.predFeedback.classList.add(msg.payload.isCorrect ? "feedback-correct" : "feedback-incorrect");
          els.predFeedback.textContent = msg.payload.feedback;
          els.predSubmit.disabled = true;
          els.predSubmit.textContent = msg.payload.isCorrect ? "✓ Correct" : "✗ Not Quite";
          // Auto-hide prediction card after 5 seconds
          setTimeout(() => { els.predCard.classList.add("hidden"); }, 5000);
          break;
        }

        case "dashboard.snapshot": {
          const p = msg.payload;
          els.statMastered.textContent = p.conceptsMastered;
          els.statInProgress.textContent = p.conceptsInProgress;
          els.statReview.textContent = p.conceptsNeedingReview;
          els.statMisconceptions.textContent = p.misconceptionCount;

          const pct = Math.round(p.averageMastery * 100);
          els.masteryPercent.textContent = pct + "%";
          els.masteryFill.style.width = pct + "%";
          const bar = document.getElementById("masteryBar");
          if (bar) bar.setAttribute("aria-valuenow", String(pct));
          els.masteryFill.style.background =
            pct >= 70 ? "var(--accent-green)" :
            pct >= 40 ? "var(--accent-amber)" : "var(--accent-red)";

          if (p.concepts.length === 0) {
            els.conceptList.innerHTML = '<div class="empty-state">No concepts tracked yet. Approve a diff block to begin learning.</div>';
          } else {
            els.conceptList.innerHTML = p.concepts.map(c => {
              const pct = Math.round(c.mastery * 100);
              const color = pct >= 70 ? "stat-green" : pct >= 40 ? "stat-amber" : "stat-red";
              const reviewTag = c.needsReview ? '<span class="review-badge">Review</span>' : '';
              return '<div class="concept-item">' +
                '<span class="concept-name">' + escapeHtml(c.conceptId) + '</span>' +
                '<span class="concept-mastery ' + color + '">' + pct + '%</span>' +
                reviewTag +
              '</div>';
            }).join("");
          }
          break;
        }
      }
    });

    function escapeHtml(text) {
      const div = document.createElement("div");
      div.textContent = text;
      return div.innerHTML;
    }
  </script>
</body>
</html>`;
  }
}
