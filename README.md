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
│    ├─ GuidedRevealEngine  (guided reveal sessions)                  │
│    │    Intent → Analyst → Solution → split → Explain → Review → Ask│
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
| `@codedrona/agent-runtime` | `GuidedRevealEngine`, model providers, Intent/Analyst/Solution/Explainability/Reviewer/Question agents, `PrivacyGuardAgent`, `PromptInjectionDefense`, `ContractEvaluator` |
| `@codedrona/test-fixtures` | `sampleValidContract`, shared by the test suites |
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
| `coachela.provider` | `auto` | `auto` uses an OpenRouter key if set, then a built-in VS Code language model (for example GitHub Copilot), then an Anthropic key. `anthropic` uses Claude through the Anthropic API. `openrouter` uses any model on OpenRouter. `vscode-lm` uses the built-in model only. `mock` returns deterministic placeholder output for offline demos and tests. |
| `coachela.model` | `claude-opus-5-5` | Claude model ID used when the provider is `anthropic`. |
| `coachela.openrouterModel` | `anthropic/claude-opus-5.5` | OpenRouter model ID used when the provider is `openrouter`. Choose a model that supports structured outputs. |
| `coachela.languageModelFamily` | *(empty)* | Model family for `vscode-lm` and `auto`, for example `gpt-4o` or `claude-sonnet-4`. Empty picks a Copilot model if available. |
| `coachela.revealMode` | `build` | Default mode for guided sessions. In `build`, you write every step yourself; CoachELA gives the goal, asks a question on concepts you have not mastered (mastery < 0.6, a recorded misconception, or no history), checks your code, and helps only when you ask. In `fast`, CoachELA reveals each piece with its explanation. Also selectable in the Coach sidebar. The earlier values `teach` and `balanced` are read as `build`. |
| `coachela.verifyCommand` | `npm test` | Command run in the workspace root after a checkpoint piece is applied. CoachELA asks before running it; leave empty to turn checkpoint verification off. |

**OpenRouter notes:** requests ask for strict JSON-schema output and set `provider.require_parameters`, so OpenRouter only routes to endpoints that honour the schema, and `provider.data_collection: "deny"`, so it skips endpoints that store or train on prompts. Your prompts and code still pass through OpenRouter as well as the model's provider. Anthropic-only features (refusal fallbacks, `effort`) are not used on this path.

### Build mode (default)

In Build mode you write the code ([07-guided-build-spec.md](07-guided-build-spec.md)). CoachELA writes the complete solution first, but keeps it hidden and uses it only as an answer key. Then, step by step:

1. **Goal.** You see what the step must achieve, as an outcome you could test ("when the divisor is zero, `divide` should fail loudly"), plus any names other code relies on. Never the code.
2. **Think first.** On concepts you have not mastered, a short question comes first. It leads into writing and never unlocks code.
3. **Write.** A *Write here* marker in the editor shows where the step goes. Type it in your own file.
4. **Check** (CodeLens, sidebar, or `check` in `@coachela`):
   - CoachELA runs a few calls (for example `divide(1, 0)`) against its hidden solution and then against your code, in a temporary folder outside your workspace. Any version that behaves the same passes, with your own names for helpers, your own conditions, your own error messages.
   - If something is off, it tells you what *your* code does and asks a question about it.
   - It also re-checks earlier steps, so you notice if you broke one.
   - Running code needs your approval once per session. Checks need `node` (TypeScript: Node 22.6+) or `python`. Steps without such checks use `coachela.verifyCommand`, or you can mark them done yourself.
5. **Help only when you ask:** **I'm stuck** climbs from a hint, to the concept's name, to a skeleton, to a fill-in (which you still type), to CoachELA's version with **Insert for me**.
6. **Eureka.** When your step works, CoachELA names the idea you used and shows its own version and Why Stack for comparison.

The session summary shows steps built by you, built with help, and shown, and roughly how many of the changed lines you wrote. Anything you saw in full before writing counts as shown.

### Fast mode (guided reveal)

Choose **Fast** to have CoachELA reveal each piece instead ([06-guided-reveal-spec.md](06-guided-reveal-spec.md)):

1. The SolutionAgent writes the complete solution (up to 8 files, 2,000 changed lines) before you see anything. It is held in memory only; nothing is written to your files yet.
2. The solution is split into pieces by enclosing function or class; files a piece imports come first and tests come last. A coverage check confirms every changed line belongs to exactly one piece.
3. Each piece gets its own Why Stack (validated, with up to 2 retries) and review. In Teach mode each piece also gets a multiple-choice prediction question; a question that quotes the hidden code is discarded and that piece is revealed directly.
4. For each piece you answer a question (L0). Each wrong answer or hint gives more help: a nudge (L1), a skeleton with bodies hidden (L2), then a fill-in with 1–3 lines blanked (L3). A correct answer, **Show me**, **Skip question**, or any four answers reveal the code with its Why Stack (L4).
5. **Apply** writes one piece and attaches a Knowledge Anchor. If the file changed since generation, the piece is placed by its surrounding code; if that is not possible, the session is marked stale instead of overwriting your edits. **Abandon** discards everything not yet applied.

R2 added the full L0–L4 ladder (skeleton at L2, fill-in at L3), more question types, Balanced mode, and checkpoint verification. R3 added:

- **`@coachela` in Chat.** `@coachela /new <task>` starts a session; replies continue the same session shown in the sidebar, with buttons for each answer.
- **Drift handling.** If you edit a file mid-session, pieces are placed by surrounding context. If that is not possible, **Regenerate remaining pieces** rebuilds the rest from your current code.

R4 added:

- **Resume.** Each session is saved after every action to this workspace's extension storage (local, never synced, never a file in your project). After a reload, run **CoachELA: Resume Session**, click **Resume a saved session…** in the sidebar, or type `@coachela /resume`. An interrupted checkpoint run asks again before running. **CoachELA: Delete Saved Sessions** removes the saved hidden code; applied pieces stay in your files. Up to 5 sessions are kept.
- **Write it myself.** On a checkpoint piece (when `coachela.verifyCommand` is set), write the piece in a scratch copy of the file and click **Check my version**:
  - If your version matches CoachELA's, ignoring whitespace, it counts as correct.
  - Otherwise, after you approve, CoachELA writes your version to the file, runs the verify command, and restores the file. Passing means nothing broke, not that the piece is complete, so both versions are shown and you choose which one to apply.
  - Applying your own version regenerates the remaining pieces against it.
- **Checked answer keys.** Before a session starts, **Check answer keys** runs each value question's expression against the hidden solution as of that piece:
  - The run happens in a temporary folder outside your workspace (`node` for JavaScript/TypeScript, with TypeScript needing Node 22.6+; `python` for Python), and the folder is deleted afterwards.
  - A key the run confirms is marked verified.
  - A question the run contradicts is dropped, and that piece is revealed directly.
  - A check that cannot run leaves its key labelled "not executed".

With a live provider, the ExplainabilityAgent writes the Why Stack from the diff and context only; if the `ContractValidator` rejects it, the validator errors are sent back to the model on the retry (up to 2 retries). Requests that Claude declines are re-run on a fallback model via server-side `fallbacks`; a session that still cannot be prepared reports the reason in the sidebar. Task budgets now count real token usage.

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
| `CoachELA: Resume Session` | Pick a saved guided session in this workspace and continue it |
| `CoachELA: Delete Saved Sessions` | Remove every saved guided session (and its hidden code) from this workspace's storage |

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

## Privacy & Data

- **Local-first**: all anchors, learning states, and events are stored in memory (with JSON export) — nothing leaves the machine by default.
- **Secret redaction**: event payloads are scanned for API keys, JWTs, and private key headers before storage.
- **Audit log**: every data operation is recorded in a tamper-evident `AuditEntry` log, included in exports.
- **Delete**: `deleteWorkspaceData(workspaceId)` removes all anchors, states, events, graph nodes/edges, and audit entries.
- **Prompt-injection defense**: file content is scanned for override patterns before being embedded in model prompts.
- **Saved guided sessions**: include the hidden staged code, so they are kept only in VS Code's per-workspace extension storage (local, not synced, not in your project) and removed when a session completes or is abandoned, or with **CoachELA: Delete Saved Sessions**.

---

## Milestones

| Milestone | Status | Scope |
|---|---|---|
| M0 — Foundation | ✅ | Monorepo, contracts, extension shell |
| M1 — Safe Coach Loop | ✅ | Webview, diff manager, undo, secrets |
| M2 — Analysis & Anchors | ✅ | AST engine, graph, decorations, anchor explorer |
| M3 — Learning State Engine | ✅ | Mastery scoring, spaced review, dashboard |
| M4 — Living Architecture Map | ✅ | Graph view, test discovery, sandbox, debug workflow |
| M5 — Specialized Agents | ✅ | Specialist agents, privacy guard, evaluator (the M5 orchestrator was replaced by the guided reveal engine in M7) |
| M6 — Beta Hardening | ✅ | Performance, a11y, CI, packaging, docs |
| M7 — Guided reveal | 🚧 R1 done | Staged solution, piece decomposition, Teach/Fast modes in the sidebar |

---

## Release Gates

| Gate | Criterion | Status |
|---|---|---|
| 1 | No critical security findings | ✅ PrivacyGuard + PromptInjectionDefense active |
| 2 | No unapproved file mutation in tests | ✅ Guided pieces are written only on an explicit Apply, through `DiffManager` |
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
- Any code change that reaches the workspace must come from an explicit user action (for example, Apply in a guided session) and go through `DiffManager`.
- New packages must export from their `src/index.ts`.

---

## License

MIT — see [LICENSE](./LICENSE) for details.

*Content was rephrased for compliance with licensing restrictions.*
