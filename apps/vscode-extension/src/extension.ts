import * as vscode from "vscode";
import * as childProcess from "node:child_process";
import * as path from "node:path";
import { CoachCommands } from "@codedrona/contracts";
import type { HumanCheckpoint } from "@codedrona/contracts";
import { ActivationGuard } from "./activation-guard.js";
import {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  MockLLMProvider,
  OpenRouterProvider,
  OrchestratorEngine,
  type LLMProviderGateway,
  type OrchestratorHooks,
} from "@codedrona/agent-runtime";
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
import { WorkspaceContextReader } from "./context-reader.js";
import type { CoachTaskRunSummary } from "./coach-webview.js";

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
  const orchestratorHooks: OrchestratorHooks = {
    applyPatch: async (patch, contract) => {
      const change = await diffManager.applyBlockChange({
        taskId: contract.taskId,
        blockId: contract.blockId,
        fileRelativePath: patch.targetFile,
        newContent: patch.newContent,
        summary: contract.change.summary,
      });
      try {
        const lastLine = Math.max(0, patch.newContent.split("\n").length - 1);
        anchorManager.createAnchor({
          id: `anchor-${change.changeId}`,
          workspaceId: contract.change.files.length > 0
            ? vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? "default-workspace"
            : "default-workspace",
          blockId: contract.blockId,
          source: {
            uri: patch.targetFile,
            start: { line: 0, character: 0 },
            end: { line: lastLine, character: 0 },
          },
          content: contract,
        });
        for (const concept of contract.concepts) {
          learningEngine.recordEvent({
            id: `evt-applied-${change.changeId}-${concept.id}`,
            workspaceId: vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? "default-workspace",
            userId: "default-user",
            conceptId: concept.id,
            kind: "modified",
            payload: { blockId: contract.blockId, changeId: change.changeId },
            timestamp: new Date().toISOString(),
          });
        }
        anchorExplorer.refresh();
        decorationManager.updateDecorations(vscode.window.activeTextEditor);
        learningDashboard.triggerPrediction(contract);
      } catch (error) {
        await diffManager.revertChange(change.changeId);
        throw error;
      }
      return { applied: true, changeId: change.changeId, summary: change.summary };
    },
    verifyPatch: async (_patch, contract) => runWorkspaceVerification(contract.change.summary),
  };

  /** Builds an orchestrator for one task, or returns undefined if no usable provider is configured. */
  const createOrchestrator = async (): Promise<OrchestratorEngine | undefined> => {
    const provider = await resolveProvider(secretManager);
    if (!provider) return undefined;
    return new OrchestratorEngine(
      undefined,
      async (checkpoint) => requestTaskCheckpoint(checkpoint, provider),
      orchestratorHooks,
      provider
    );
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
    learningEngine,
    async (prompt) => runCoachTask(prompt, createOrchestrator)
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
        await runCoachTask(input, createOrchestrator);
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

/**
 * Resolves the model provider from settings. Returns undefined (after telling
 * the user how to fix it) when the configured provider cannot be used; it
 * never silently falls back to the offline mock.
 */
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

async function requestTaskCheckpoint(checkpoint: HumanCheckpoint, provider: LLMProviderGateway): Promise<boolean> {
  let detail = provider.isLive
    ? `Model: ${provider.name}. Review carefully: generated code can be wrong.\n\n${checkpoint.description}`
    : `Offline mock mode: generated code is a deterministic placeholder, not a real implementation. Set "coachela.provider" to "anthropic" or "openrouter" for real generation.\n\n${checkpoint.description}`;
  if (checkpoint.kind === "plan-approval") {
    const blocks = checkpoint.data?.blocks;
    if (Array.isArray(blocks)) {
      detail += `\n\n${blocks.map((block) => {
        const entry = block as { title?: string; targetFile?: string; description?: string };
        return `• ${entry.title ?? "Block"} — ${entry.targetFile ?? "unknown file"}\n  ${entry.description ?? ""}`;
      }).join("\n")}`;
    }
  } else if (checkpoint.kind === "diff-approval") {
    const diff = typeof checkpoint.data?.diff === "string" ? checkpoint.data.diff : "No diff preview was provided.";
    const document = await vscode.workspace.openTextDocument({ language: "diff", content: diff });
    await vscode.window.showTextDocument(document, { preview: true });
    detail += "\n\nReview the opened diff. No workspace file is changed until you approve.";
  }

  const choice = await vscode.window.showWarningMessage(
    `CoachELA approval required: ${checkpoint.kind}`,
    { modal: true, detail },
    "Approve",
    "Cancel"
  );
  return choice === "Approve";
}

async function runCoachTask(
  prompt: string,
  createOrchestrator: () => Promise<OrchestratorEngine | undefined>
): Promise<CoachTaskRunSummary> {
  const orchestrator = await createOrchestrator();
  if (!orchestrator) {
    return { taskId: "", finalState: "NeedsAttention", summary: "No model provider is configured.", applied: false };
  }
  const workspaceContext = await WorkspaceContextReader.readAgentContext();
  // Real model calls use far more than the unit-test default budget, and the
  // timer also runs while the user reviews plan and diff approvals.
  const result = await orchestrator.run({
    rawPrompt: prompt,
    workspaceContext,
    budget: { maxTokens: 250_000, maxCalls: 20, timeoutMs: 30 * 60_000 },
  });
  const reason = result.history.at(-1)?.metadata?.reason;
  const verification = result.verification?.summary;
  const summary = result.finalState === "Complete"
    ? `Task completed. ${verification ?? "Verification passed."}`
    : `Task stopped at ${result.finalState}${typeof reason === "string" ? `: ${reason}` : "."}`;

  if (result.finalState === "Complete") {
    vscode.window.showInformationMessage(`CoachELA: ${summary}`);
  } else {
    vscode.window.showWarningMessage(`CoachELA: ${summary}`);
  }

  return {
    taskId: result.taskId,
    finalState: result.finalState,
    summary,
    applied: result.application?.applied === true,
  };
}

async function runWorkspaceVerification(summary: string): Promise<{
  passed: boolean;
  summary: string;
  evidence: Array<{ kind: "test"; ref: string; claim: string }>;
}> {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) return { passed: false, summary: "Workspace folder is no longer available.", evidence: [] };

  const approval = await vscode.window.showWarningMessage(
    "CoachELA requests permission to run the workspace test suite.",
    { modal: true, detail: "Command: pnpm test\nThis command may execute project-defined scripts. It will not run unless approved." },
    "Run Tests",
    "Cancel"
  );
  if (approval !== "Run Tests") {
    return { passed: false, summary: "Test command was not approved; verification was deferred.", evidence: [] };
  }

  const outputChannel = vscode.window.createOutputChannel("CoachELA Verification");
  outputChannel.clear();
  outputChannel.appendLine(`Verification: ${summary}`);
  outputChannel.appendLine("Command: pnpm test");

  const result = await new Promise<{ code: number | null; output: string; timedOut: boolean }>((resolve) => {
    const child = childProcess.spawn("pnpm", ["test"], {
      cwd: workspaceFolder.uri.fsPath,
      shell: process.platform === "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const append = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 250_000) output = output.slice(-250_000);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve({ code: null, output, timedOut: true });
    }, 120_000);
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: null, output: `${output}\n${error.message}`, timedOut: false });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output, timedOut: false });
    });
  });

  outputChannel.appendLine(result.output || "(no output)");
  outputChannel.appendLine(result.timedOut ? "Timed out after 120 seconds." : `Exit code: ${result.code}`);
  outputChannel.show(true);
  const passed = !result.timedOut && result.code === 0;
  return {
    passed,
    summary: result.timedOut
      ? "Workspace test suite timed out after 120 seconds."
      : `Workspace test suite ${passed ? "passed" : "failed"}${result.code === null ? " to start" : ` (exit ${result.code})`}.`,
    evidence: [{
      kind: "test",
      ref: "pnpm test",
      claim: `Test command ${passed ? "passed" : "did not pass"}; output is available in the CoachELA Verification channel.`,
    }],
  };
}
