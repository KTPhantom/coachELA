# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Fixed
- The Coach sidebar's **Hint**, **Show me** and **Skip question** buttons sent no piece id, so the engine ignored them; they now work.
- Anchors and learning events from guided sessions were recorded under the workspace folder URI, while the Learning dashboard, Run Prediction, Run Sandbox, and Export Learning Data read `default-workspace`, so none of them saw guided-session data. The extension now uses one workspace id for all of them.
- The diagnostics watcher and **Debug Error with Hypotheses** always passed an empty graph; they now use the graph from the Architecture Map (built when the map is opened or refreshed).
- Each debug, sandbox, and export run created a new output channel; channels are now created once and reused.
- `AnchorManager.createAnchor` returned an anchor whose `updatedAt` differed from the stored copy, which made an anchor test fail intermittently.
- **CoachELA: Review Diff** now focuses the Coach sidebar instead of only showing a message.

### Added
- **Build mode, rollout B1** ([07-guided-build-spec.md](07-guided-build-spec.md)): the learner writes every step in their own file, and CoachELA guides and checks.
  - CoachELA still generates the whole solution first, but keeps it hidden as an answer key. Each step shows a goal written as an observable outcome (`GoalAgent`, leak-checked, falling back to the title) and the interface other code relies on (`interfaceOf`). A priming question appears only on weak or new concepts; a wrong answer gets a hint and one retry, and the question never unlocks code.
  - A *Write here* marker in the editor (a decoration plus a CodeLens with **Check** and **I'm stuck**) shows where the step goes. CoachELA never edits the file to mark it.
  - **Check** reads the learner's editor text, unsaved edits included:
    - An unchanged file is refused.
    - The same code as CoachELA's, ignoring whitespace, is built.
    - Otherwise the step's probes must match. The `ProbeAgent` proposes calls, and their expected results come from running the hidden solution twice in a temporary folder (unstable probes are dropped). The learner's files are then run on the same calls (`runProbes`, values or `throws <ErrorName>`), so any correct version passes.
    - Earlier steps' probes are re-run, and a regression is reported by step.
    - Steps without probes are checked with the verify command after approval, or the learner may mark them built (recorded as unchecked).
  - Feedback on a miss states what the learner's code does and asks a question about it. It never shows CoachELA's code.
  - Help only on request: H1 hint, H2 concept, H3 skeleton, H4 fill-in (both typed by the learner into their file), H5 CoachELA's version with **Insert for me**.
  - Outcomes are honest: up to H2 counts as built, H3–H4 as built with help, and H5 as shown, however the code got into the file. The summary reports built/with help/shown and the share of changed lines the learner wrote. Built steps record `modified`; shown steps record `seen`.
  - Running code needs one approval per session ("Allow checks to run code"); "Compare text only" declines.
  - Sidebar and `@coachela` support (`check`, `stuck`, `show me`, `insert`, `next`, `mark built`, `allow checks`, `text only`).
  - `tests/m12-guided-build.test.ts` (8 tests, using the real probe runner).
- **Guided reveal, rollout R4** ([06-guided-reveal-spec.md](06-guided-reveal-spec.md) §7.1, §7.3, §13, §19):
  - Session persistence and resume. `StagingVault.snapshot`/`restore` make a versioned, JSON-safe copy of a session; snapshots from another version or with a broken shape are refused. The extension saves after every action to `workspaceState` (local, never synced, never a workspace file), keeps up to 5, and deletes a session's entry when it completes or is abandoned. `GuidedRevealEngine.resume` sends an interrupted checkpoint run back to awaiting approval, restarts the budget timer, and uses the current provider and verify command. New commands **CoachELA: Resume Session** and **CoachELA: Delete Saved Sessions**, a sidebar **Resume a saved session…** button, and `@coachela /resume`.
  - Write it myself on checkpoint pieces when `coachela.verifyCommand` is set. The learner writes the piece in a scratch copy of the file. A version that matches CoachELA's, ignoring whitespace (`sameCode`), is correct at once. Any other version gets a trial run after approval: `SandboxManager.runExperiment` writes it, runs the command, and always restores the file. A pass shows both versions so the learner chooses which to apply. A failure climbs the reveal ladder and shows the output. Applying the learner's version records `modified` and `tested` and regenerates the remaining pieces against it.
  - Sandbox-verified answer keys. Value questions carry a hidden `check` expression. A ready session offers **Check answer keys**, which runs each check against the solution as of its piece in a temporary folder outside the workspace (`node`, `python`), then deletes the folder. A matching result marks the key verified. A contradicted question is dropped, and its piece is revealed directly. A check that cannot run keeps the "expected answer (not executed)" label.
  - `tests/m11-guided-r4.test.ts` (12 tests).
- **Guided reveal, rollout R3** ([06-guided-reveal-spec.md](06-guided-reveal-spec.md) §19):
  - `@coachela` chat participant: start a session with `@coachela /new <task>` (or just describe the task) and continue the same session the Coach sidebar shows. Replies are rendered only from the session view, so chat never shows code a level hides; buttons send the next answer back to `@coachela`. Answers can also be typed: a letter or number for a choice, numbers for an Order question, one line per blank for a fill-in, or words such as `hint`, `show me`, `skip`, `apply`, `regenerate`, `abandon`.
  - VS Code Language Model provider (`vscode-lm`), which runs CoachELA on an editor-provided model such as GitHub Copilot without an API key. A Copilot model is preferred; `coachela.languageModelFamily` picks a model family. The JSON schema goes into the prompt, the reply's JSON object is extracted (`extractJsonObject`) and validated as before, and a reply without valid JSON is retried once.
  - Workspace-drift handling: when a file changed since generation, a piece is placed by matching its replaced lines plus up to 3 lines of context on each side (`guided/rebase.ts`), so edits elsewhere in the file no longer stop the session. If the match is missing or not unique the session goes stale, and **Regenerate remaining pieces** writes a new solution from the current files, keeps the pieces already applied, and continues.
  - `tests/m10-guided-r3.test.ts` (13 tests).
- **Guided reveal, rollout R2** ([06-guided-reveal-spec.md](06-guided-reveal-spec.md) §19):
  - Full scaffolding ladder L0–L4 (`guided/reveal-policy.ts`): each incorrect answer climbs one rung, a partial Explain answer jumps to L2, hints climb to L3 at most; any four answers reach L4.
  - Deterministic scaffolds (`guided/scaffolds.ts`): an L2 skeleton (signatures kept, bodies hidden) and an L3 fill-in that blanks the 1–3 added lines with the most logic. Context lines from the diff are shown; only staged lines are hidden.
  - Question types predict-choice, predict-value, locate, order and explain (`QuestionAgent`); the engine assigns each piece its allowed types, so Locate needs two or more changed files and at most one in three questions is Explain.
  - Deterministic graders (`guided/graders.ts`) that normalize typed answers (case, whitespace, quotes, trailing `;`, numeric equality) and flag near-misses.
  - `AnswerGraderAgent` for Explain answers and typed near-misses, grounded only in the piece's question, key or Why Stack, diff and the answer. It may raise a deterministic grade but never lower it; a model-judged miss can be disputed, which downgrades it to `partial` and is logged to the **CoachELA Grade Disputes** output channel.
  - Model-assisted decomposition (`DecomposerAgent`), accepted only through `applyGrouping`'s deterministic checks (coverage, known ids, one file per piece, import order, titles that do not quote code); after two rejected proposals the mechanical pieces are used.
  - Balanced mode (now the default): questions only on concepts with mastery below 0.6, a misconception, or no history; mastery is re-checked when each piece opens.
  - Checkpoint verification: after a checkpoint piece is applied, the sidebar asks before running `coachela.verifyCommand`; a failure pauses the session in `needs-attention` with the output (run again, continue without verifying, or abandon); a pass records `tested`.
  - Learning events `explained`, `modified` (completed fill-in) and `misconception-detected` from guided sessions.
  - When the task budget runs out mid-session, grading stops (answers count as `partial`) and the remaining pieces are revealed directly.
  - Sidebar inputs for every question type (an ↑/↓ list for Order), the skeleton, the fill-in, disputes, checkpoint tags and the verification card.
  - `tests/m9-guided-r2.test.ts` (21 tests).
- **Guided reveal, rollout R1** ([06-guided-reveal-spec.md](06-guided-reveal-spec.md)) — `GuidedRevealEngine` generates the complete solution up front (`SolutionAgent`), splits it into pieces by enclosing symbol with import-aware ordering and a coverage check (`guided/decomposer.ts`, `guided/hunks.ts`), explains, validates, and reviews every piece, and writes one multiple-choice prediction question per piece in Teach mode (`QuestionAgent`, with a check that rejects questions quoting the hidden code). Staged code lives only in the in-memory `StagingVault`, which exposes a piece's diff only at reveal level L4. The deterministic reveal policy uses L0 (ask), L1 (hint), and L4 (reveal); every piece reaches L4 within two actions. Apply writes one piece through `DiffManager`, preserves the file's line endings, and marks the session stale instead of overwriting files changed since generation.
- Coach sidebar rewritten for guided sessions: Teach/Fast mode, piece list, question, hint, Show me, Skip question, reveal with Why Stack, risks, and verification, Apply, Abandon, completion summary, undo.
- Setting `coachela.revealMode` (`teach` | `fast`, default `teach`).
- `diffLines`, `changedLineRange`, and context-line hunks in `buildUnifiedDiff`.
- `tests/m8-guided-reveal.test.ts` (19 tests) covering hunks, decomposition, reveal policy, leak checks, and the engine end to end with a fake host.
- **Claude provider** — `AnthropicProvider` (`packages/agent-runtime/src/anthropic-provider.ts`) built on the official `@anthropic-ai/sdk`: streams responses, constrains output with `output_config.format` JSON schemas, enables server-side refusal `fallbacks`, and reports real token usage. Default model `claude-opus-5-5`.
- **OpenRouter provider** — `OpenRouterProvider` (`packages/agent-runtime/src/openrouter-provider.ts`) calls OpenRouter's chat-completions API with `fetch` (no new dependency). Sends strict `response_format.json_schema`, `provider.require_parameters` for schema requests, and `provider.data_collection: "deny"`; raises errors reported in HTTP 200 bodies, truncation, refusals, and content filtering. Default model `anthropic/claude-opus-5.5`.
- **Real code generation** — `CodeAgent` asks the live provider for the complete new file content and assumptions as schema-validated JSON; files over 200,000 characters are refused instead of truncated.
- **Model-written Why Stack** — `ExplainabilityAgent` generates the Why Stack, concepts, risks, verification steps, and uncertainty from the diff and context pack only; task metadata and evidence references stay deterministic. Validator errors from a rejected attempt are fed into the retry prompt.
- **Full-file unified diff** (`buildUnifiedDiff`) for the approval view, replacing the 5-line preview.
- Settings `coachela.provider` (`anthropic` | `openrouter` | `mock`), `coachela.model`, and `coachela.openrouterModel`; commands `CoachELA: Set API Key` and `CoachELA: Clear API Key`, which act on the selected provider (`OPENROUTER_API_KEY` is read as a fallback for OpenRouter).
- `AgentResultTrace.tokensUsed`; the orchestrator charges real token usage against the task budget instead of a fixed estimate.
- `tests/m7-real-provider.test.ts` (23 tests) covering both providers, live agents, retry feedback, and diffing with a fake client.
- MIT license files at the repository and VS Code extension package roots.

### Changed
- **Breaking:** `coachela.revealMode` is now `build` (default) or `fast`. The earlier `teach` and `balanced` values are read as `build`, whose priming question uses Balanced's rule. The engine keeps the Teach and Balanced reveal modes internally until Build mode is proven.
- **Breaking:** `coachela.provider` now defaults to `auto`, which uses an OpenRouter key if one is set, then a built-in VS Code language model, then an Anthropic key, and otherwise offers setup. Set the provider explicitly to keep the previous behavior.
- The extension now requires VS Code 1.90 or later (`engines.vscode` `^1.90.0`) for the Language Model and Chat APIs.
- `SandboxManager.runCommand(command, timeoutMs)` replaces the private test runner and is used for checkpoint verification.
- Regenerating remaining pieces restarts the task budget's timer (it pauses while waiting for the learner, spec §12), so a long session no longer fails with "Task budget exceeded" on regeneration.
- Finished guided sessions are removed from the in-memory vault instead of being kept until the window closes.
- `GuidedVerification` has a `kind` (`checkpoint` or `own-code`).
- `ExplainabilityAgent` takes a `ChangeToExplain` (id, title, file, diff, assumptions) and `ReviewerAgent` takes `{ file, diff, contract }` instead of the old planner block and patch types. The reviewer now checks only added lines for `any` and TODO/FIXME/HACK, so existing code around a change no longer produces warnings.
- `buildUnifiedDiff` always emits context hunks (3 lines by default) and computes hunk positions in one pass instead of rescanning earlier lines for each hunk.
- `SecretManager.getConfiguredProviders` checks only the supported providers (Anthropic, OpenRouter), in parallel.
- `noUnusedLocals` is enabled in `tsconfig.base.json`.
- The Release Gate 3 evaluator test now scores contracts produced by guided sessions instead of the removed orchestrator.
- Coach sidebar tasks and **CoachELA: Start New Task** now run guided sessions instead of the orchestrator's plan/diff approval dialogs. `OrchestratorEngine` remains in `agent-runtime` for the evaluator and tests.
- The extension resolves the configured provider per task and no longer silently uses the mock; with no API key it offers to set one or switch to offline mock mode.
- Guided sessions prepared by the extension use a 400,000-token / 60-call / 30-minute budget, since every piece is explained (and questioned in Teach mode) up front.
- `LLMRequest` drops `temperature` (rejected by current Claude models) and adds `system` and `jsonSchema`; `LLMProviderGateway` adds `isLive`.
- README release gates 3 and 5 are marked as not yet measured on real model output.
- VSIX packaging now includes only the extension bundle, manifest, and license; repository and license metadata are declared.
- Updated remaining user-facing product labels and README command names to CoachELA.

### Removed
- The M5 orchestrator pipeline, now unused by the extension: `OrchestratorEngine`, `TaskStateMachine`, `PolicyManager`, `PlannerAgent`, `CodeAgent`, `TutorAgent`, and `FeatureFlags`, with their tests. The guided reveal engine reuses the Intent, Repository Analyst, Explainability, Reviewer, and Privacy Guard agents.
- Unused code: `LazyService`, `ActivationGuard.elapsed`, `DiffManager.getUndoStack`, `GuidedRevealEngine.getView`, `AnchorManager.getRepository` and `markStale`, the `Tool`/`ToolRisk`/`HumanCheckpoint`/`PromptInjectionAlert`/`Message` contract types, unused `AgentName` entries, the webview messages `secrets.saveKey`, `settings.request`, `confidence.rate`, `review.start`, `sandbox.run`, `debug.selectHypothesis`, `sandbox.result`, and `debug.hypotheses`, and `GraphViewProvider`'s unused `AnchorManager` parameter.
- The unused TypeScript and Python fixture projects under `packages/test-fixtures/fixtures` (including committed `.pyc` files); `__pycache__/` and `*.pyc` are now git-ignored.
- The M1 `TaskPlanner` (`apps/vscode-extension/src/planner.ts`) and its test; the sidebar no longer has a separate planner path.
- Unused webview messages `diff.approve`, `diff.reject`, `plan.approve`, and `diff.preview`, and the extension's orchestrator approval and `pnpm test` verification helpers.

---

## [0.6.0] — 2026-09-30 — M6: Beta Hardening

### Added
- **ActivationGuard** — measures extension activation wall-clock time; warns in the output channel if the 500 ms target is exceeded (`apps/vscode-extension/src/activation-guard.ts`).
- **LazyService\<T\>** — generic deferred-initialisation wrapper to keep activation fast.
- **FeatureFlags** — runtime feature-flag registry with 8 named flags: `experimentalAgents`, `sandboxMode`, `telemetryOptIn`, `multiProviderGateway`, `graphViewBeta`, `debugWorkflow`, `learningDashboard`, `promptInjectionDefense` (`packages/agent-runtime/src/feature-flags.ts`).
- **Audit log** — every data operation (anchor created/updated, event recorded, export, import, delete) now writes a tamper-evident `AuditEntry` to `LocalStoreRepository`.
- **Secret redaction in event payloads** — `recordEvent()` applies pattern-based redaction (API keys, JWTs, env vars, private-key headers) before storing payloads.
- **Complete `deleteWorkspaceData`** — now deletes graph nodes, graph edges, and audit log entries in addition to anchors, learning states, and events; also exposed `storeSummary()` for post-delete verification.
- **GitHub Actions CI pipeline** — `.github/workflows/ci.yml` with install → typecheck → test → build → package VSIX → release jobs.
- **VSIX packaging** — `@vscode/vsce` added to extension devDependencies; `package` script added to both extension and root `package.json`.
- **`activationEvents`** — extension now declares lazy activation events (`onCommand:coach.startTask`, `onCommand:coach.explainSelection`, `onView:codedrona.coachView`).
- **Accessibility audit** — all three webviews (Coach, Learning Dashboard, Architecture Map) updated with:
  - `@media (prefers-reduced-motion: reduce)` — disables transitions and animations.
  - `:focus-visible` keyboard-focus rings with VS Code button colour.
  - `.sr-only` utility class for screen-reader-only content.
  - ARIA landmark roles (`banner`, `main`/`region`, `toolbar`, `progressbar`, `alert`).
  - `aria-live` regions for dynamic content (status, prediction feedback, stats).
  - `aria-label` and `aria-labelledby` on all interactive and figure elements.
  - `<label>` elements (including `.sr-only`) for all form inputs.
- **M6 test suite** — `tests/m6-beta-hardening.test.ts` covering activation guard, feature flags, audit log, secret redaction, and export/delete completeness (Release Gate 6 verified).

### Changed
- `LocalStoreRepository.exportWorkspaceData()` now includes the `auditLog` in the export payload.
- `LocalStoreRepository.importWorkspaceData()` merges imported audit log entries.
- Extension `activate()` wraps all synchronous setup in `ActivationGuard` and calls `guard.finish()` at the end.

### Fixed
- `deleteWorkspaceData()` previously left `graphNodes` and `graphEdges` populated after deletion; now removed.

---

## [0.5.0] — 2026-09-30 — M5: Specialized Agents & Quality

### Added
- **7 specialist agents** in `packages/agent-runtime/src/agents/`:
  - `IntentAgent` — rule-based intent normalization, clarification detection, constraint/criteria extraction.
  - `RepositoryAnalystAgent` — keyword-scored file relevance, convention detection, risk surfacing.
  - `PlannerAgent` — decomposes goal into one logical block per entry-point file; appends test block for test intents.
  - `CodeAgent` — LLM call via `MockLLMProvider`, wraps output as named ESM export, builds diff preview, declares mutation request.
  - `ExplainabilityAgent` — produces complete `ExplainabilityContract` from intent + context + patch.
  - `ReviewerAgent` — checks `any` type, TODO markers, high-severity risks, evidence quality, Why Stack length.
  - `TutorAgent` — adaptive difficulty based on mastery score (easy \<0.3, medium \<0.6, hard ≥0.6); down-grades on misconceptions.
- **PrivacyGuardAgent** — 7 secret patterns; blocks on unredactable private-key material.
- **PromptInjectionDefense** — 10 injection patterns; `scan()` + `scanAll()`.
- **ContractEvaluator** — 5-dimension scoring; `buildGoldenSet()` achieves 95.2 % pass rate (Release Gate 3 ✓).
- **OrchestratorEngine** — full build-and-teach pipeline with budget tracking, PrivacyGuard pre-flight, injection scan on intake, 2-retry Explain→Validate loop, and `HumanCheckpoint` gates.
- **`TaskBudget`**, **`HumanCheckpoint`**, **`AgentName`** added to `@codedrona/contracts`.
- **M5 test suite** — `tests/m5-agents.test.ts` (68 tests across 13 suites).

---

## [0.4.0] — 2026-09-30 — M4: Living Architecture Map & Verification

### Added
- **`GraphProjectionService`** — `project(filter)`, `getNeighborhood()`, `tracePath()`, `findNodesByFile()`.
- **`TestDiscoveryService`** — discovers test files, links evidence to anchors by file/symbol overlap, deduplicates evidence refs.
- **`GraphViewProvider`** — sidebar webview with pure-SVG force-directed layout, kind/file/depth filter toolbar, click-to-navigate.
- **`SandboxManager`** — applies patch, runs tests via `child_process.spawn`, always reverts in `finally`.
- **`DebugWorkflowService`** — maps diagnostics to graph nodes; generates ranked `DebugHypothesis[]` from anchor risks, `whatBreaks`, symbol matches.
- **`graph.snapshot`**, **`sandbox.result`**, **`debug.hypotheses`** message types added to contracts.
- **`coach.runSandbox`** and **`coach.debugError`** commands registered.
- **`codedrona.graphView`** sidebar panel registered.
- **Vitest config** + **vscode mock stub** (`tests/__mocks__/vscode.ts`) — unblocks unit testing of extension-host files.
- **M4 test suite** — `tests/m4-graph-verification.test.ts` (27 tests).

---

## [0.3.0] — 2026-09-30 — M3: Learning State Engine

### Added
- **`LearningStateEngine`** — event-sourced; processes `seen`, `explained`, `predicted`, `modified`, `tested`, `recalled`, `misconception-detected`; Leitner-style spaced-review scheduling.
- **Concept taxonomy** — `registerConcept()`, `getConceptMeta()`, `listConceptMeta()` with name + prerequisite awareness.
- **Priority review queue** — `ReviewQueueItem` with `hasMisconceptions` + `isOverdue` flags; sorted: misconceptions → overdue → mastery ascending.
- **`AnchorManager`** auto-fires `seen` + `explained` events per concept on anchor creation; registers concept taxonomy.
- **`LearningDashboardProvider`** — sidebar webview with mastery bars, concept list, prediction challenge card.
- **Prediction loop** — auto-triggers `LearningDashboardProvider.triggerPrediction()` after each approved diff block.
- **M3 test suite** — `tests/m3-learning-engine.test.ts` (19 tests across 5 suites).

---

## [0.2.0] — 2026-09-30 — M2: Analysis & Knowledge Anchors

### Added
- **`@codedrona/ast-engine`** — `ASTParser` (TypeScript/JavaScript/Python), `GraphBuilder`, `DriftDetector`.
- **`LocalStoreRepository`** — in-memory store with `exportWorkspaceData()`, `importWorkspaceData()`, `deleteWorkspaceData()`.
- **`DecorationManager`** — inline `⚓` gutter badges with Why Stack hover tooltips.
- **`AnchorExplorerProvider`** — sidebar tree view with click-to-navigate.
- **M2 test suite** — `tests/m2-analysis-anchors.test.ts` (7 tests).

---

## [0.1.0] — 2026-09-30 — M1: Safe Coach Loop

### Added
- **`CoachWebviewProvider`** — VS Code-themed sidebar webview with bidirectional typed message bridge.
- **`TaskPlanner`** — decomposes outcomes into logical blocks with full `ExplainabilityContract`.
- **`DiffManager`** — safe-write gate; in-memory undo stack with `revertChange()`.
- **`SecretManager`** — wraps `ExtensionContext.secrets` (`SecretStorage`) for API key storage.
- **M1 test suite** — `tests/m1-coach-loop.test.ts` (2 tests).

---

## [0.0.1] — 2026-09-30 — M0: Foundation

### Added
- **pnpm monorepo** with TypeScript ES2022/NodeNext strict mode.
- **`@codedrona/contracts`** — `ExplainabilityContract`, `KnowledgeAnchor`, `LearningState`, `GraphNode`/`GraphEdge`, message envelopes, agent interfaces (all Zod-validated).
- **`@codedrona/explainability`** — `ContractValidator` with vague-phrase detection, evidence checks, confidence calibration.
- **`@codedrona/knowledge-engine`** — `AnchorManager`, `LearningStateEngine`, `PredictionEngine`.
- **`@codedrona/agent-runtime`** — `MockLLMProvider`, `PolicyManager`, `TaskStateMachine`.
- **`@codedrona/test-fixtures`** — TypeScript calculator fixture + Python API fixture + `sampleValidContract`.
- **VS Code extension shell** — 9 commands registered, activation lifecycle, Coach webview placeholder.
- **Git repository** initialised; `.gitignore` configured for Node/Python/VS Code.
- **M0 test suite** — `tests/contracts.test.ts` (8 tests); calculator fixture (2 tests).

[Unreleased]: https://github.com/codedrona/codedrona/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/codedrona/codedrona/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/codedrona/codedrona/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/codedrona/codedrona/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/codedrona/codedrona/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/codedrona/codedrona/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/codedrona/codedrona/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/codedrona/codedrona/releases/tag/v0.0.1
