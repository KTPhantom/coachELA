import * as vscode from "vscode";
import { CoachCommands } from "@codedrona/contracts";
import type { RevealMode } from "@codedrona/contracts";
import { ActivationGuard } from "./activation-guard.js";
import {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  GuidedRevealEngine,
  MockLLMProvider,
  OpenRouterProvider,
  StagingVault,
  type GuidedHooks,
  type LLMProviderGateway,
} from "@codedrona/agent-runtime";
import { AnchorManager, LearningStateEngine, PredictionEngine } from "@codedrona/knowledge-engine";
import { DiffManager } from "./diff-manager.js";
import { SecretManager } from "./secrets.js";
import { CoachWebviewProvider, defaultRevealMode, type GuidedController } from "./coach-webview.js";
import { registerChatParticipant } from "./chat-participant.js";
import { DecorationManager } from "./decorations.js";
import { AnchorExplorerProvider } from "./anchor-explorer.js";
import { LearningDashboardProvider } from "./learning-dashboard.js";
import { GraphViewProvider } from "./graph-view.js";
import { SandboxManager } from "./sandbox-manager.js";
import { DebugWorkflowService } from "./debug-workflow.js";
import { WorkspaceContextReader } from "./context-reader.js";
import { VSCodeLanguageModelProvider } from "./vscode-lm-provider.js";
import { GuidedSessionStore } from "./session-store.js";
import { runKeyCheck, runProbes } from "./key-checker.js";
import { BUILD_COMMANDS, BuildMarker } from "./build-marker.js";
import type { DebugAnalysis } from "./debug-workflow.js";

export function activate(context: vscode.ExtensionContext): void {
  // ── Activation performance guard (target: < 500 ms) ───────────────────────
  const guard = new ActivationGuard(500);

  // ── Core services ──────────────────────────────────────────────────────────
  // One id for every in-memory store, so anchors and learning events written by
  // guided sessions are the ones the dashboard and commands read back.
  const workspaceId = vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? "default-workspace";
  const userId = "default-user";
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

  // ── Guided reveal (06-guided-reveal-spec.md) ─────────────────────────────
  // Staged code lives in this in-memory vault. Snapshots are saved after every
  // action to workspaceState (§13 P1: local, never synced, never in the workspace).
  const stagingVault = new StagingVault();
  const guidedEngines = new Map<string, GuidedRevealEngine>();
  const sessionStore = new GuidedSessionStore(context.workspaceState);
  const saveSession = (sessionId: string): Promise<void> =>
    sessionStore.save(sessionId, stagingVault.snapshot(sessionId)).then(undefined, () => undefined);

  const guidedHooks: GuidedHooks = {
    readFile: async (relativePath) => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return undefined;
      const uri = vscode.Uri.joinPath(folder.uri, relativePath);
      const open = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
      return open ? open.getText() : WorkspaceContextReader.readFileContent(relativePath);
    },
    applyPiece: async (request) => {
      const change = await diffManager.applyBlockChange({
        taskId: request.sessionId,
        blockId: request.pieceId,
        fileRelativePath: request.file,
        newContent: request.newContent,
        summary: request.title,
      });
      try {
        anchorManager.createAnchor({
          id: `anchor-${change.changeId}`,
          workspaceId,
          blockId: request.pieceId,
          source: {
            uri: request.file,
            start: { line: request.range.startLine, character: 0 },
            end: { line: request.range.endLine, character: 0 },
          },
          content: request.contract,
        });
        anchorExplorer.refresh();
        decorationManager.updateDecorations(vscode.window.activeTextEditor);
      } catch (error) {
        await diffManager.revertChange(change.changeId);
        throw error;
      }
      coachProvider.post({
        type: "change.applied",
        payload: {
          changeId: change.changeId,
          blockId: request.pieceId,
          files: [request.file],
          summary: request.title,
          canUndo: diffManager.canUndo(),
        },
      });
      return { applied: true, changeId: change.changeId, summary: change.summary };
    },
    conceptEvidence: (conceptIds) =>
      conceptIds.map((conceptId) => {
        const state = learningEngine.getState(workspaceId, userId, conceptId);
        return state
          ? { mastery: learningEngine.getMasteryScore(workspaceId, userId, conceptId), misconceptions: state.misconceptions.length }
          : { misconceptions: 0 };
      }),
    onLearningEvent: (event) => {
      for (const conceptId of event.conceptIds) {
        learningEngine.recordEvent({
          id: `evt-${event.kind}-${event.pieceId}-${conceptId}-${Date.now()}`,
          workspaceId,
          userId,
          conceptId,
          kind: event.kind,
          payload: {
            sessionId: event.sessionId,
            pieceId: event.pieceId,
            ...(event.grade ? { grade: event.grade } : {}),
            ...(event.belief ? { description: event.belief } : {}),
          },
          timestamp: new Date().toISOString(),
        });
      }
    },
    onDispute: (dispute) =>
      showOutput("CoachELA Grade Disputes", [
        `Session ${dispute.sessionId}, piece ${dispute.pieceId}`,
        `Question: ${dispute.question}`,
        `Answer: ${dispute.answer}`,
        `Feedback: ${dispute.reason}`,
      ], false),
    readWorkspace: () => WorkspaceContextReader.readAgentContext(),
    // Runs only after the learner clicks "Check answer keys"; in a temp folder, never the workspace.
    checkKey: (request) => runKeyCheck(request),
    // Build mode checks; also only after the learner allowed checks to run code.
    runProbes: (request) => runProbes(request),
    onProgress: (stage) => coachProvider.post({ type: "guided.progress", payload: { stage } }),
  };

  /**
   * Hooks that run `coachela.verifyCommand`; the engine calls them only after
   * the learner approved. `trial` (Write it myself) writes the learner's own
   * version, runs the command, and always restores the file (runExperiment
   * reverts in `finally`), so they can still choose which version to apply.
   */
  const commandHooks = (): Pick<GuidedHooks, "verifier" | "trial"> => {
    const command = vscode.workspace.getConfiguration("coachela").get<string>("verifyCommand", "npm test").trim();
    if (!command) return {};
    return {
      verifier: { command, run: () => sandboxManager.runCommand(command, 120_000) },
      trial: async ({ file, content }) => {
        const result = await sandboxManager.runExperiment({
          taskId: "guided-trial",
          blockId: `trial-${Date.now()}`,
          fileRelativePath: file,
          newContent: content,
          summary: "Trial run of your version",
          testCommand: command,
          timeoutMs: 120_000,
        });
        return { passed: result.passed, output: result.output };
      },
    };
  };

  // Write it myself: one scratch editor per piece, holding the learner's own code.
  const scratchDocs = new Map<string, vscode.TextDocument>();
  const openScratch = async (sessionId: string, pieceId: string): Promise<void> => {
    const view = stagingVault.get(sessionId) ? stagingVault.toView(sessionId) : undefined;
    const current = view?.current;
    if (!current || current.pieceId !== pieceId || !current.canWriteMyself) return;
    let doc = scratchDocs.get(pieceId);
    if (!doc || doc.isClosed) {
      const folder = vscode.workspace.workspaceFolders?.[0];
      const existing = folder ? vscode.workspace.textDocuments.find((d) => d.uri.toString() === vscode.Uri.joinPath(folder.uri, current.file).toString()) : undefined;
      const content = (await guidedHooks.readFile(current.file)) ?? "";
      doc = await vscode.workspace.openTextDocument({ content, language: existing?.languageId ?? languageFor(current.file) });
      scratchDocs.set(pieceId, doc);
    }
    await vscode.window.showTextDocument(doc, { preview: false });
    vscode.window.showInformationMessage(
      `CoachELA: Write "${current.title}" in this scratch copy of ${current.file}, then click "Check my version". Your file is not changed until you apply.`
    );
  };

  // Build mode's *Write here* marker follows every view the controller returns.
  const buildMarker = new BuildMarker();
  context.subscriptions.push(buildMarker);

  const guidedController: GuidedController = {
    start: async (prompt: string, mode: RevealMode) => {
      const provider = await resolveProvider(secretManager);
      if (!provider) return { reason: "No model provider is configured." };
      const engine = new GuidedRevealEngine(provider, { ...guidedHooks, ...commandHooks() }, stagingVault);
      const workspaceContext = await WorkspaceContextReader.readAgentContext();
      // Real model calls use far more than the unit-test default budget.
      const result = await engine.prepare({
        rawPrompt: prompt,
        workspaceContext,
        mode,
        budget: { maxTokens: 400_000, maxCalls: 60, timeoutMs: 30 * 60_000 },
      });
      if (!result.ok) return { reason: result.reason };
      guidedEngines.set(result.view.sessionId, engine);
      await saveSession(result.view.sessionId);
      buildMarker.update(result.view);
      return { view: result.view };
    },
    act: async (sessionId, action) => {
      const engine = guidedEngines.get(sessionId);
      if (!engine) throw new Error("This guided session is no longer available. Start a new one.");
      if (action.type === "submit-own" && action.content === undefined) {
        const doc = scratchDocs.get(action.pieceId);
        if (!doc || doc.isClosed) {
          await openScratch(sessionId, action.pieceId);
          return stagingVault.toView(sessionId);
        }
        action = { ...action, content: doc.getText() };
      }
      const view = await engine.act(sessionId, action);
      await saveSession(sessionId);
      buildMarker.update(view);
      if (view.status === "complete" || view.status === "abandoned") {
        guidedEngines.delete(sessionId);
        stagingVault.delete(sessionId);
      }
      return view;
    },
    view: (sessionId) => (stagingVault.get(sessionId) ? stagingVault.toView(sessionId) : undefined),
    writeMyself: openScratch,
    saved: () => sessionStore.list().filter((s) => !guidedEngines.has(s.sessionId)),
    resume: async (sessionId) => {
      const snapshot = sessionStore.load(sessionId);
      if (!snapshot) return { reason: "That saved session no longer exists." };
      const provider = await resolveProvider(secretManager);
      if (!provider) return { reason: "No model provider is configured." };
      const engine = new GuidedRevealEngine(provider, { ...guidedHooks, ...commandHooks() }, stagingVault);
      const resumed = engine.resume(snapshot);
      if (!resumed.ok) {
        await sessionStore.delete(sessionId);
        return { reason: resumed.reason };
      }
      guidedEngines.set(sessionId, engine);
      await saveSession(sessionId);
      buildMarker.update(resumed.view);
      return { view: resumed.view };
    },
  };

  // ── Webview providers ──────────────────────────────────────────────────────
  const learningDashboard = new LearningDashboardProvider(
    context.extensionUri,
    learningEngine,
    predictionEngine,
    workspaceId,
    userId
  );

  const graphViewProvider = new GraphViewProvider(context.extensionUri);

  // ── Tree view: Knowledge Anchors ───────────────────────────────────────────
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("coachela.anchorExplorer", anchorExplorer)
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

  // ── Output channels (created once, reused by every command) ──────────────
  const channels = new Map<string, vscode.OutputChannel>();
  /** Writes to a reused output channel: replaces and shows it, or (replace = false) appends quietly, as a log. */
  const showOutput = (name: string, lines: string[], replace = true): void => {
    let channel = channels.get(name);
    if (!channel) {
      channel = vscode.window.createOutputChannel(name);
      channels.set(name, channel);
      context.subscriptions.push(channel);
    }
    if (replace) channel.clear();
    channel.appendLine(lines.join("\n"));
    if (replace) channel.show(true);
  };
  const showHypotheses = (analysis: DebugAnalysis): void =>
    showOutput("CoachELA Debug", [
      `═══ Debug Hypotheses for: ${analysis.context.fileUri} ═══`,
      `Error: ${analysis.context.message}`,
      "───",
      ...analysis.hypotheses.flatMap((h) => [
        `[${h.rank}] ${h.description} (${h.confidence} confidence)`,
        `    Experiment: ${h.suggestedExperiment}`,
        "",
      ]),
    ]);

  // ── M4: Watch diagnostics and surface debug hypotheses ────────────────────
  context.subscriptions.push(
    debugWorkflow.watchDiagnostics(
      (analysis) => {
        const top = analysis.hypotheses[0];
        if (!top) return;
        void vscode.window
          .showWarningMessage(`CoachELA Debug: ${top.description}`, "Show Hypotheses")
          .then((choice) => {
            if (choice === "Show Hypotheses") showHypotheses(analysis);
          });
      },
      () => graphViewProvider.getGraph()
    )
  );

  // ── Coach webview (must come after M4 services are constructed) ────────────
  const coachProvider = new CoachWebviewProvider(context.extensionUri, diffManager, secretManager, guidedController);

  // ── @coachela chat participant (R3): same sessions, mirrored to the sidebar ─
  context.subscriptions.push(
    registerChatParticipant(guidedController, defaultRevealMode, (view) =>
      coachProvider.post({ type: "guided.session", payload: { view } })
    )
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      CoachWebviewProvider.viewType,
      coachProvider
    )
  );

  // ── Activation complete — measure and warn if slow ────────────────────────
  guard.finish();

  // ── Commands ───────────────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand(CoachCommands.START_TASK, async () => {
      const input = await vscode.window.showInputBox({
        prompt: "Describe the outcome or feature you would like to build with CoachELA",
        placeHolder: "e.g., Add token refresh logic to authentication service",
      });
      if (input) {
        await vscode.commands.executeCommand(`${CoachWebviewProvider.viewType}.focus`);
        await coachProvider.startTask(input);
      }
    }),

    // Build mode: the marker's CodeLens acts on the step and mirrors the result to the sidebar.
    ...(["check", "stuck"] as const).map((type) =>
      vscode.commands.registerCommand(type === "check" ? BUILD_COMMANDS.CHECK : BUILD_COMMANDS.STUCK, async (sessionId: string, pieceId: string) => {
        try {
          const view = await guidedController.act(sessionId, { type, pieceId });
          coachProvider.post({ type: "guided.session", payload: { view } });
          await vscode.commands.executeCommand(`${CoachWebviewProvider.viewType}.focus`);
        } catch (error) {
          vscode.window.showErrorMessage(`CoachELA: ${error instanceof Error ? error.message : String(error)}`);
        }
      })
    ),
    vscode.commands.registerCommand(BUILD_COMMANDS.SHOW, () => vscode.commands.executeCommand(`${CoachWebviewProvider.viewType}.focus`)),

    vscode.commands.registerCommand(CoachCommands.RESUME_SESSION, async (sessionId?: string) => {
      const saved = guidedController.saved();
      if (saved.length === 0) {
        vscode.window.showInformationMessage("CoachELA: No saved guided sessions in this workspace.");
        return;
      }
      const id = sessionId ?? (await vscode.window.showQuickPick(
        saved.map((s) => ({
          label: s.goal.length > 70 ? `${s.goal.slice(0, 67)}…` : s.goal,
          description: `${s.applied}/${s.total} applied · ${s.status}`,
          detail: `Saved ${new Date(s.savedAt).toLocaleString()}`,
          sessionId: s.sessionId,
        })),
        { placeHolder: "Resume which guided session?" }
      ))?.sessionId;
      if (!id) return;
      const result = await guidedController.resume(id);
      if ("reason" in result) {
        vscode.window.showWarningMessage(`CoachELA: ${result.reason}`);
        return;
      }
      await vscode.commands.executeCommand(`${CoachWebviewProvider.viewType}.focus`);
      coachProvider.post({ type: "guided.session", payload: { view: result.view } });
    }),

    vscode.commands.registerCommand(CoachCommands.DELETE_SAVED_SESSIONS, async () => {
      const count = sessionStore.list().length;
      if (count === 0) {
        vscode.window.showInformationMessage("CoachELA: No saved guided sessions in this workspace.");
        return;
      }
      const choice = await vscode.window.showWarningMessage(
        `Delete ${count} saved guided session(s)? Their hidden code is removed from this workspace's storage. Pieces you already applied stay in your files.`,
        { modal: true },
        "Delete"
      );
      if (choice === "Delete") await sessionStore.clear();
    }),

    vscode.commands.registerCommand(CoachCommands.SET_API_KEY, async () => {
      const provider = await pickKeyProvider("Which provider's API key do you want to set?");
      if (!provider) return;
      const key = await vscode.window.showInputBox({
        prompt: `Enter your ${KEY_PROVIDERS[provider].label} API key. It is stored in VS Code SecretStorage, not in settings.`,
        password: true,
        ignoreFocusOut: true,
      });
      if (key && key.trim()) {
        await secretManager.setApiKey(provider, key);
        vscode.window.showInformationMessage(`CoachELA: ${KEY_PROVIDERS[provider].label} API key saved.`);
      }
    }),
    vscode.commands.registerCommand(CoachCommands.CLEAR_API_KEY, async () => {
      const provider = await pickKeyProvider("Which provider's API key do you want to remove?");
      if (!provider) return;
      await secretManager.deleteApiKey(provider);
      vscode.window.showInformationMessage(`CoachELA: ${KEY_PROVIDERS[provider].label} API key removed.`);
    }),
    vscode.commands.registerCommand(CoachCommands.EXPLAIN_SELECTION, () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showWarningMessage("Please select code to explain with CoachELA.");
        return;
      }
      const selectedText = editor.document.getText(editor.selection);
      vscode.window.showInformationMessage(
        `CoachELA: Analyzing selected block (${selectedText.split("\n").length} lines)`
      );
    }),

    vscode.commands.registerCommand(CoachCommands.REVIEW_DIFF, () =>
      vscode.commands.executeCommand(`${CoachWebviewProvider.viewType}.focus`)
    ),

    vscode.commands.registerCommand(CoachCommands.OPEN_ANCHOR, (anchorId?: string) => {
      if (anchorId) {
        const anchor = anchorManager.getAnchor(anchorId);
        if (anchor) {
          vscode.window.showInformationMessage(`CoachELA: Opened anchor "${anchor.content.whyStack.what}"`);
          return;
        }
      }
      vscode.window.showInformationMessage("CoachELA: Knowledge Anchor explorer opened.");
    }),

    vscode.commands.registerCommand(CoachCommands.RUN_PREDICTION, () => {
      const anchors = anchorManager.listAnchors(workspaceId);
      if (anchors.length > 0) {
        const lastAnchor = anchors[anchors.length - 1];
        learningDashboard.triggerPrediction(lastAnchor.content);
        vscode.window.showInformationMessage("CoachELA: Prediction challenge launched in Learning Dashboard.");
      } else {
        vscode.window.showWarningMessage("CoachELA: No Knowledge Anchors available for prediction. Apply a piece first.");
      }
    }),

    vscode.commands.registerCommand(CoachCommands.REFRESH_GRAPH, async () => {
      await graphViewProvider.refresh();
      vscode.window.showInformationMessage("CoachELA: Living architecture map refreshed.");
    }),

    vscode.commands.registerCommand(CoachCommands.EXPORT_LEARNING_DATA, () => {
      const dashboard = learningEngine.getDashboard(workspaceId, userId);
      const rule = "═══════════════════════════════════════════";
      showOutput("CoachELA Learning Data", [
        rule,
        "  CoachELA Learning State Export",
        rule,
        `Total Concepts: ${dashboard.totalConcepts}`,
        `Average Mastery: ${Math.round(dashboard.averageMastery * 100)}%`,
        `Mastered: ${dashboard.conceptsMastered}`,
        `In Progress: ${dashboard.conceptsInProgress}`,
        `Needing Review: ${dashboard.conceptsNeedingReview}`,
        `Active Misconceptions: ${dashboard.misconceptionCount}`,
        "───────────────────────────────────────────",
        ...dashboard.concepts.map(
          (c) => `  ${c.conceptId}: ${Math.round(c.mastery * 100)}% mastery, ${c.exposure} exposures${c.needsReview ? " ⚠ REVIEW" : ""}`
        ),
        rule,
      ]);
      vscode.window.showInformationMessage("CoachELA: Learning state exported to output channel.");
    }),

    vscode.commands.registerCommand(CoachCommands.REVERT_CHANGE, async (changeId?: string) => {
      const reverted = await diffManager.revertChange(changeId);
      if (reverted) {
        anchorExplorer.refresh();
        decorationManager.updateDecorations(vscode.window.activeTextEditor);
        vscode.window.showInformationMessage(`CoachELA: Successfully reverted change "${reverted.summary}".`);
      } else {
        vscode.window.showWarningMessage("CoachELA: No change available to revert.");
      }
    }),

    // ── M4 commands ──────────────────────────────────────────────────────────

    vscode.commands.registerCommand(CoachCommands.RUN_SANDBOX, async () => {
      const anchors = anchorManager.listAnchors(workspaceId);
      if (anchors.length === 0) {
        vscode.window.showWarningMessage("CoachELA: No anchors available. Apply a piece first.");
        return;
      }
      const anchor = anchors[anchors.length - 1];
      const files = anchor.content.change.files;
      if (files.length === 0) return;

      vscode.window.showInformationMessage("CoachELA: Running sandbox what-if experiment…");
      try {
        const result = await sandboxManager.runExperiment({
          taskId: anchor.content.taskId,
          blockId: anchor.content.blockId,
          fileRelativePath: files[0],
          newContent: "// sandbox what-if placeholder",
          summary: `Sandbox for ${anchor.content.change.summary}`,
        });
        const status = result.passed ? "✓ Tests passed" : "✗ Tests failed";
        showOutput("CoachELA Sandbox", [`═══ Sandbox Result: ${status} (${result.durationMs}ms) ═══`, result.output]);
        vscode.window.showInformationMessage(`CoachELA Sandbox: ${status}. Change has been reverted.`);
      } catch (err) {
        vscode.window.showErrorMessage(`CoachELA Sandbox: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand(CoachCommands.DEBUG_ERROR, () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage("CoachELA: Open a file with errors to use Debug Error.");
        return;
      }
      const diagnostics = vscode.languages.getDiagnostics(editor.document.uri);
      const errors = diagnostics.filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
      if (errors.length === 0) {
        vscode.window.showInformationMessage("CoachELA: No errors found in the active file.");
        return;
      }

      const diag = errors[0];
      const { nodes, edges } = graphViewProvider.getGraph();
      const analysis = debugWorkflow.analyse(
        {
          message: diag.message,
          fileUri: editor.document.uri.fsPath,
          line: diag.range.start.line,
          source: diag.source,
          severity: diag.severity,
        },
        nodes,
        edges
      );
      showHypotheses(analysis);
      vscode.window.showInformationMessage(
        `CoachELA: Found ${analysis.hypotheses.length} hypothesis(es) for the active error.`
      );
    })
  );
}

export function deactivate(): void {
  // Cleanup handled by context.subscriptions
}

const KEY_PROVIDERS = {
  anthropic: { label: "Anthropic", envVar: "ANTHROPIC_API_KEY" },
  openrouter: { label: "OpenRouter", envVar: "OPENROUTER_API_KEY" },
} as const;
type KeyProvider = keyof typeof KEY_PROVIDERS;

/** Uses the configured provider; asks only when the offline mock is selected. */
async function pickKeyProvider(placeHolder: string): Promise<KeyProvider | undefined> {
  const configured = vscode.workspace.getConfiguration("coachela").get<string>("provider", "auto");
  if (configured === "anthropic" || configured === "openrouter") return configured;
  const pick = await vscode.window.showQuickPick(
    (Object.keys(KEY_PROVIDERS) as KeyProvider[]).map((id) => ({ label: KEY_PROVIDERS[id].label, id })),
    { placeHolder }
  );
  return pick?.id;
}

/**
 * Resolves the model provider from settings. Returns undefined (after telling
 * the user how to fix it) when the configured provider cannot be used; it
 * never silently falls back to the offline mock.
 *
 * `auto` (the default) tries, in order: an OpenRouter key, the editor's
 * built-in language model (`vscode.lm`), an Anthropic key.
 */
async function resolveProvider(secretManager: SecretManager): Promise<LLMProviderGateway | undefined> {
  const config = vscode.workspace.getConfiguration("coachela");
  const providerName = config.get<string>("provider", "auto");
  const family = config.get<string>("languageModelFamily", "").trim() || undefined;
  const keyFor = async (provider: KeyProvider) =>
    (await secretManager.getApiKey(provider)) ?? process.env[KEY_PROVIDERS[provider].envVar];
  const fromKey = (provider: KeyProvider, apiKey: string): LLMProviderGateway =>
    provider === "openrouter"
      ? new OpenRouterProvider({ apiKey, model: config.get<string>("openrouterModel", DEFAULT_OPENROUTER_MODEL) })
      : new AnthropicProvider({ apiKey, model: config.get<string>("model", DEFAULT_ANTHROPIC_MODEL) });

  switch (providerName) {
    case "mock":
      return new MockLLMProvider("Generated implementation stub");
    case "vscode-lm": {
      const lm = await VSCodeLanguageModelProvider.create(family);
      if (lm) return lm;
      vscode.window.showErrorMessage(
        "CoachELA: no editor language model is available. Install or sign in to a model provider such as GitHub Copilot, or choose another `coachela.provider`."
      );
      return undefined;
    }
    case "anthropic":
    case "openrouter": {
      const apiKey = await keyFor(providerName);
      if (apiKey) return fromKey(providerName, apiKey);
      return offerSetup(config, `CoachELA needs an ${KEY_PROVIDERS[providerName].label} API key to generate code.`);
    }
    default: {
      const openrouterKey = await keyFor("openrouter");
      if (openrouterKey) return fromKey("openrouter", openrouterKey);
      const lm = await VSCodeLanguageModelProvider.create(family);
      if (lm) return lm;
      const anthropicKey = await keyFor("anthropic");
      if (anthropicKey) return fromKey("anthropic", anthropicKey);
      return offerSetup(config, "CoachELA found no model: set an OpenRouter or Anthropic API key, or sign in to an editor model such as GitHub Copilot.");
    }
  }
}

async function offerSetup(config: vscode.WorkspaceConfiguration, message: string): Promise<undefined> {
  const choice = await vscode.window.showErrorMessage(message, "Set API Key", "Use Offline Mock");
  if (choice === "Set API Key") {
    await vscode.commands.executeCommand(CoachCommands.SET_API_KEY);
  } else if (choice === "Use Offline Mock") {
    await config.update("provider", "mock", vscode.ConfigurationTarget.Global);
  }
  return undefined;
}

/** Language id for a scratch editor when the real file is not open. */
function languageFor(file: string): string {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  const ids: Record<string, string> = {
    ts: "typescript", tsx: "typescriptreact", js: "javascript", jsx: "javascriptreact", mjs: "javascript", cjs: "javascript",
    py: "python", java: "java", go: "go", rs: "rust", cs: "csharp", rb: "ruby", php: "php", json: "json", md: "markdown",
  };
  return ids[ext] ?? "plaintext";
}
