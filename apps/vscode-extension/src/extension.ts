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
import { CoachWebviewProvider, type GuidedController } from "./coach-webview.js";
import { DecorationManager } from "./decorations.js";
import { AnchorExplorerProvider } from "./anchor-explorer.js";
import { LearningDashboardProvider } from "./learning-dashboard.js";
import { GraphViewProvider } from "./graph-view.js";
import { SandboxManager } from "./sandbox-manager.js";
import { DebugWorkflowService } from "./debug-workflow.js";
import { WorkspaceContextReader } from "./context-reader.js";

export function activate(context: vscode.ExtensionContext): void {
  // ── Activation performance guard (target: < 500 ms) ───────────────────────
  const guard = new ActivationGuard(500);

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

  // ── Guided reveal (06-guided-reveal-spec.md, R1) ──────────────────────────
  // Staged code lives only in this in-memory vault; it is never persisted.
  const stagingVault = new StagingVault();
  const guidedEngines = new Map<string, GuidedRevealEngine>();
  const workspaceId = () => vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? "default-workspace";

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
          workspaceId: workspaceId(),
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
    onLearningEvent: (event) => {
      for (const conceptId of event.conceptIds) {
        learningEngine.recordEvent({
          id: `evt-${event.kind}-${event.pieceId}-${conceptId}-${Date.now()}`,
          workspaceId: workspaceId(),
          userId: "default-user",
          conceptId,
          kind: event.kind,
          payload: { sessionId: event.sessionId, pieceId: event.pieceId, ...(event.grade ? { grade: event.grade } : {}) },
          timestamp: new Date().toISOString(),
        });
      }
    },
    onProgress: (stage) => coachProvider.post({ type: "guided.progress", payload: { stage } }),
  };

  const guidedController: GuidedController = {
    start: async (prompt: string, mode: RevealMode) => {
      const provider = await resolveProvider(secretManager);
      if (!provider) return { reason: "No model provider is configured." };
      const engine = new GuidedRevealEngine(provider, guidedHooks, stagingVault);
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
      return { view: result.view };
    },
    act: async (sessionId, action) => {
      const engine = guidedEngines.get(sessionId);
      if (!engine) throw new Error("This guided session is no longer available. Start a new one.");
      const view = await engine.act(sessionId, action);
      if (view.status === "complete" || view.status === "abandoned") guidedEngines.delete(sessionId);
      return view;
    },
  };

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
          `CoachELA Debug: ${top.description}`,
          "Show Hypotheses"
        ).then((choice) => {
          if (choice === "Show Hypotheses") {
            const output = vscode.window.createOutputChannel("CoachELA Debug");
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
  const coachProvider = new CoachWebviewProvider(context.extensionUri, diffManager, secretManager, guidedController);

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

    vscode.commands.registerCommand(CoachCommands.REVIEW_DIFF, () => {
      vscode.window.showInformationMessage("CoachELA: Diff review panel focused in Coach sidebar.");
    }),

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
      const anchors = anchorManager.listAnchors("default-workspace");
      if (anchors.length > 0) {
        const lastAnchor = anchors[anchors.length - 1];
        learningDashboard.triggerPrediction(lastAnchor.content);
        vscode.window.showInformationMessage("CoachELA: Prediction challenge launched in Learning Dashboard.");
      } else {
        vscode.window.showWarningMessage("CoachELA: No Knowledge Anchors available for prediction. Approve a diff block first.");
      }
    }),

    vscode.commands.registerCommand(CoachCommands.REFRESH_GRAPH, async () => {
      await graphViewProvider.refresh();
      vscode.window.showInformationMessage("CoachELA: Living architecture map refreshed.");
    }),

    vscode.commands.registerCommand(CoachCommands.EXPORT_LEARNING_DATA, () => {
      const dashboard = learningEngine.getDashboard("default-workspace", "default-user");
      const output = vscode.window.createOutputChannel("CoachELA Learning Data");
      output.clear();
      output.appendLine("═══════════════════════════════════════════");
      output.appendLine("  CoachELA Learning State Export");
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
      const anchors = anchorManager.listAnchors("default-workspace");
      if (anchors.length === 0) {
        vscode.window.showWarningMessage("CoachELA: No anchors available. Approve a block first.");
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
        const output = vscode.window.createOutputChannel("CoachELA Sandbox");
        output.clear();
        output.appendLine(`═══ Sandbox Result: ${status} (${result.durationMs}ms) ═══`);
        output.appendLine(result.output);
        output.show(true);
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

      const output = vscode.window.createOutputChannel("CoachELA Debug");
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
  const configured = vscode.workspace.getConfiguration("coachela").get<string>("provider", "anthropic");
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
 */
async function resolveProvider(secretManager: SecretManager): Promise<LLMProviderGateway | undefined> {
  const config = vscode.workspace.getConfiguration("coachela");
  const providerName = config.get<string>("provider", "anthropic");
  if (providerName === "mock") {
    return new MockLLMProvider("Generated implementation stub");
  }
  const keyProvider: KeyProvider = providerName === "openrouter" ? "openrouter" : "anthropic";
  const { label, envVar } = KEY_PROVIDERS[keyProvider];

  const apiKey = (await secretManager.getApiKey(keyProvider)) ?? process.env[envVar];
  if (!apiKey) {
    const choice = await vscode.window.showErrorMessage(
      `CoachELA needs an ${label} API key to generate code.`,
      "Set API Key",
      "Use Offline Mock"
    );
    if (choice === "Set API Key") {
      await vscode.commands.executeCommand(CoachCommands.SET_API_KEY);
    } else if (choice === "Use Offline Mock") {
      await config.update("provider", "mock", vscode.ConfigurationTarget.Global);
    }
    return undefined;
  }
  if (keyProvider === "openrouter") {
    return new OpenRouterProvider({
      apiKey,
      model: config.get<string>("openrouterModel", DEFAULT_OPENROUTER_MODEL),
    });
  }
  return new AnthropicProvider({
    apiKey,
    model: config.get<string>("model", DEFAULT_ANTHROPIC_MODEL),
  });
}
