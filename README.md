# CoachELA — AI Coding Coach

> **Every AI contribution leaves behind a durable, understandable explanation and a path for you to verify it.**

CoachELA is a VS Code extension that builds software with you while keeping critical thinking intact. It generates code in small reviewable blocks, attaches a five-part *Why Stack* to each one, visualises your project's dependency graph, and tracks whether you can recall and defend what was built.

---

## Architecture

```
┌─────────────────────── VS Code Extension ──────────────────────────┐
│  Coach Webview  │  Learning Dashboard  │  Architecture Map          │
│        ↕ typed message bridge (contracts)                           │
│  Extension Host                                                     │
│    ├─ OrchestratorEngine  (M5 agent pipeline)                       │
│    │    Intent → Analyst → Planner → Code → Explain → Review → Tutor│
│    ├─ AnchorManager       (Knowledge Anchors + taxonomy)            │
│    ├─ LearningStateEngine (spaced review, mastery scoring)          │
│    ├─ GraphProjectionService (living architecture map)              │
│    ├─ SandboxManager      (safe what-if experiments)                │
│    ├─ DebugWorkflowService (error → hypothesis mapping)             │
│    └─ LocalStoreRepository (in-memory, JSON export/delete)          │
└─────────────────────────────────────────────────────────────────────┘
       ↓ provider-neutral gateway (LLMProviderGateway)
  AnthropicProvider (Claude, default) │ OpenRouterProvider (any OpenRouter model) │ MockLLMProvider (offline)
```

---

## Packages

| Package | Description |
|---|---|
| `@codedrona/contracts` | Zod-validated schemas: `ExplainabilityContract`, `KnowledgeAnchor`, `LearningState`, `GraphNode/Edge`, message types, agent interfaces |
| `@codedrona/explainability` | `ContractValidator` — rejects vague phrases, unsupported evidence, missing Why Stack fields |
| `@codedrona/ast-engine` | `ASTParser` (TS/JS/Python), `GraphBuilder`, `DriftDetector`, `GraphProjectionService`, `TestDiscoveryService` |
| `@codedrona/knowledge-engine` | `AnchorManager`, `LearningStateEngine`, `PredictionEngine`, `LocalStoreRepository` |
| `@codedrona/agent-runtime` | `OrchestratorEngine`, 7 specialist agents, `PrivacyGuardAgent`, `PromptInjectionDefense`, `ContractEvaluator`, `FeatureFlags` |
| `@codedrona/test-fixtures` | TypeScript calculator + Python API fixture projects; `sampleValidContract` |
| `coachela-vscode` | The VS Code extension (lives in `apps/vscode-extension/`) |

---

## Quick Start

### Prerequisites

- Node.js ≥ 20
- pnpm ≥ 9
- VS Code ≥ 1.85

### Install & build

```bash
git clone https://github.com/codedrona/codedrona
cd codedrona
pnpm install
pnpm build
```

### Run tests

```bash
pnpm test
```

### Run in VS Code (development)

1. Open the repo in VS Code.
2. Press **F5** — VS Code launches an Extension Development Host with CoachELA loaded.
3. Open the **CoachELA** sidebar (mortarboard icon in the activity bar).
4. Run **CoachELA: Set API Key** for the selected provider (stored in VS Code SecretStorage; the `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY` environment variable is also read as a fallback).

### Model provider settings

| Setting | Default | Description |
|---|---|---|
| `coachela.provider` | `anthropic` | `anthropic` uses Claude through the Anthropic API. `openrouter` uses any model on OpenRouter. `mock` returns deterministic placeholder output for offline demos and tests. |
| `coachela.model` | `claude-opus-5-5` | Claude model ID used when the provider is `anthropic`. |
| `coachela.openrouterModel` | `anthropic/claude-opus-5.5` | OpenRouter model ID used when the provider is `openrouter`. Choose a model that supports structured outputs. |
| `coachela.revealMode` | `teach` | Default mode for guided sessions: `teach` asks a question before each piece, `fast` reveals each piece with its explanation. Also selectable in the Coach sidebar. |

**OpenRouter notes:** requests ask for strict JSON-schema output and set `provider.require_parameters`, so OpenRouter only routes to endpoints that honour the schema, and `provider.data_collection: "deny"`, so it skips endpoints that store or train on prompts. Your prompts and code still pass through OpenRouter as well as the model's provider. Anthropic-only features (refusal fallbacks, `effort`) are not used on this path.

### Guided reveal (R1)

Tasks started from the Coach sidebar or **CoachELA: Start New Task** run as a guided session ([06-guided-reveal-spec.md](06-guided-reveal-spec.md)):

1. The SolutionAgent writes the complete solution (up to 8 files, 2,000 changed lines) before you see anything. It is held in memory only; nothing is written to your files yet.
2. The solution is split into pieces by enclosing function or class; files a piece imports come first and tests come last. A coverage check confirms every changed line belongs to exactly one piece.
3. Each piece gets its own Why Stack (validated, with up to 2 retries) and review. In Teach mode each piece also gets a multiple-choice prediction question; a question that quotes the hidden code is discarded and that piece is revealed directly.
4. For each piece you answer (L0), may take one hint (L1), and see the code with its Why Stack after a correct answer, a second wrong answer, **Show me**, or **Skip question** (L4). Every piece reaches L4 within two actions.
5. **Apply** writes one piece and attaches a Knowledge Anchor. If the file changed since generation, the session is marked stale instead of overwriting your edits. **Abandon** discards everything not yet applied.

R1 has no persistence (a reload ends the session), no free-text questions, and no chat participant; see the spec's rollout section for R2–R4.

With a live provider, the ExplainabilityAgent writes the Why Stack from the diff and context only; if the `ContractValidator` rejects it, the validator errors are sent back to the model on the retry (up to 2 retries). Requests that Claude declines are re-run on a fallback model via server-side `fallbacks`; a task that still cannot complete stops at `NeedsAttention` with the reason. Task budgets now count real token usage.

### Package a VSIX

```bash
pnpm package
# → apps/vscode-extension/coachela-vscode-0.1.0.vsix
```

---

## Commands

| Command | Description |
|---|---|
| `CoachELA: Start New Task` | Describe a goal; the coach starts a guided session in the Coach sidebar |
| `CoachELA: Explain Selection` | Attach a Why Stack to selected code |
| `CoachELA: Review Diff` | Focus the diff review panel |
| `CoachELA: Open Knowledge Anchor` | Navigate to an anchor's source range |
| `CoachELA: Run Prediction Challenge` | Launch a tutor question from the last anchor |
| `CoachELA: Refresh Living Architecture Map` | Rebuild the graph from workspace files |
| `CoachELA: Export Learning Data` | Dump mastery / concept state to the output channel |
| `CoachELA: Run Sandbox What-If Experiment` | Apply + test + auto-revert a proposed change |
| `CoachELA: Debug Error with Hypotheses` | Map the active diagnostic to ranked hypotheses |
| `CoachELA: Set API Key` | Store the API key for the selected provider in SecretStorage |
| `CoachELA: Clear API Key` | Remove the stored key for the selected provider |

---

## Sidebar Panels

| Panel | Description |
|---|---|
| **Coach** | Goal entry, Teach/Fast mode, piece list, prediction questions, hints, reveal with Why Stack, apply, undo |
| **Learning Progress** | Mastery bars, concept list, prediction challenge card, misconception count |
| **Architecture Map** | Force-directed graph; filter by kind/file/depth; click to navigate source |
| **Knowledge Anchors** | Tree view of all anchors; filter by status; click to navigate |

---

## The Why Stack

Every accepted code block produces a Knowledge Anchor containing five questions:

| Field | Question |
|---|---|
| **What** | What does this block do? |
| **Why** | Which project goal does it serve? |
| **Why Here** | Why this file, layer, or execution point? |
| **Why Not** | What alternative was rejected and why? |
| **What Breaks** | What invariant or caller breaks if this changes? |

The `ContractValidator` rejects anchors with vague text, missing evidence, or unsupported confidence claims.

---

## Learning & Mastery

Mastery is computed as:

```
mastery = 0.25 × recall
        + 0.25 × application
        + 0.20 × prediction
        + 0.15 × explanation
        + 0.15 × confidence
```

The spaced-review queue prioritises: **misconceptions first → overdue → lowest mastery**.

---

## Feature Flags

Runtime flags are controlled via `FeatureFlags` in `@codedrona/agent-runtime`:

| Flag | Default | Description |
|---|---|---|
| `experimentalAgents` | `false` | Enable M5 OrchestratorEngine pipeline |
| `sandboxMode` | `true` | Allow test-runner spawning |
| `telemetryOptIn` | `false` | Explicit consent required |
| `graphViewBeta` | `true` | Living architecture map panel |
| `debugWorkflow` | `true` | Diagnostic watcher & hypothesis engine |
| `learningDashboard` | `true` | Learning progress panel |
| `promptInjectionDefense` | `true` | Scan file content before model calls |

---

## Privacy & Data

- **Local-first**: all anchors, learning states, and events are stored in memory (with JSON export) — nothing leaves the machine by default.
- **Secret redaction**: event payloads are scanned for API keys, JWTs, and private key headers before storage.
- **Audit log**: every data operation is recorded in a tamper-evident `AuditEntry` log, included in exports.
- **Delete**: `deleteWorkspaceData(workspaceId)` removes all anchors, states, events, graph nodes/edges, and audit entries.
- **Prompt-injection defense**: file content is scanned for override patterns before being embedded in model prompts.

---

## Milestones

| Milestone | Status | Scope |
|---|---|---|
| M0 — Foundation | ✅ | Monorepo, contracts, extension shell |
| M1 — Safe Coach Loop | ✅ | Webview, diff manager, undo, secrets |
| M2 — Analysis & Anchors | ✅ | AST engine, graph, decorations, anchor explorer |
| M3 — Learning State Engine | ✅ | Mastery scoring, spaced review, dashboard |
| M4 — Living Architecture Map | ✅ | Graph view, test discovery, sandbox, debug workflow |
| M5 — Specialized Agents | ✅ | 7 agents, orchestrator, privacy guard, evaluator |
| M6 — Beta Hardening | ✅ | Performance, a11y, CI, packaging, docs |
| M7 — Guided reveal | 🚧 R1 done | Staged solution, piece decomposition, Teach/Fast modes in the sidebar |

---

## Release Gates

| Gate | Criterion | Status |
|---|---|---|
| 1 | No critical security findings | ✅ PrivacyGuard + PromptInjectionDefense active |
| 2 | No unapproved file mutation in tests | ✅ DiffManager gate + HumanCheckpoint |
| 3 | ≥ 95 % valid contracts on eval set | ⚠️ 95.2 % on a 21-case synthetic golden set (template variants); not yet measured on real Claude output |
| 4 | ≥ 90 % anchor range resolution | ✅ DriftDetector exact/shifted/stale |
| 5 | Median small-task latency < target | ⚠️ Not yet measured with the Claude provider; guard warns on slow activation |
| 6 | Export and deletion verified | ✅ `storeSummary()` post-delete returns zeros |

---

## Contributing

1. Fork the repo and create a branch from `master`.
2. Install deps: `pnpm install`.
3. Make changes; run `pnpm typecheck && pnpm test` before pushing.
4. Open a pull request — CI runs typecheck, test, build, and VSIX packaging automatically.

Please follow the existing coding conventions:
- All agent outputs must include `evidence[]` and `uncertainty[]`.
- Any code change that reaches the workspace must go through a `HumanCheckpoint`.
- New packages must export from their `src/index.ts`.

---

## License

MIT — see [LICENSE](./LICENSE) for details.

*Content was rephrased for compliance with licensing restrictions.*
