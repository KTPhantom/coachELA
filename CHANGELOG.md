# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added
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
- Coach sidebar tasks and **CoachELA: Start New Task** now run guided sessions instead of the orchestrator's plan/diff approval dialogs. `OrchestratorEngine` remains in `agent-runtime` for the evaluator and tests.
- The extension resolves the configured provider per task and no longer silently uses the mock; with no API key it offers to set one or switch to offline mock mode.
- Guided sessions prepared by the extension use a 400,000-token / 60-call / 30-minute budget, since every piece is explained (and questioned in Teach mode) up front.
- `LLMRequest` drops `temperature` (rejected by current Claude models) and adds `system` and `jsonSchema`; `LLMProviderGateway` adds `isLive`.
- README release gates 3 and 5 are marked as not yet measured on real model output.
- VSIX packaging now includes only the extension bundle, manifest, and license; repository and license metadata are declared.
- Updated remaining user-facing product labels and README command names to CoachELA.

### Removed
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
