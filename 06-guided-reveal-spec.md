# Guided Reveal Specification

Status: **Draft** · Supersedes the single-block flow in `04-system-architecture.md` §4 and `05-multi-agent-architecture.md` §5 once implemented.

## 1. Summary

The user asks for an outcome the way they would ask any IDE agent. CoachELA generates the **complete solution up front**, keeps it in a private **Staging Vault** (never written to disk, never shown), splits it into ordered **pieces**, and releases the pieces one at a time. Before each piece is revealed, CoachELA asks a question about it. The user's answer decides how much help comes next: a nudge, a skeleton, a fill-in-the-blanks version, or the full piece with its Why Stack. The user gets working code by the end either way; the questions change *how* they get it, not *whether* they do.

## 2. Why

- **Generation effect.** Predicting or attempting before seeing the answer produces stronger learning than reading a finished answer. This makes `01-product-spec.md` §5 step 7 (predict, experiment, answer) the gate for each piece instead of a follow-up after the code is applied.
- **Coherent solutions.** Generating the whole solution first means pieces are consistent with each other, and questions can refer to where the code is going ("this function will receive an empty list; what should it return?").
- **Differentiation.** Other IDE agents optimize for handing over a finished diff. CoachELA's product is the path to the diff.

## 3. Goals and non-goals

**Goals**
- Every generated change reaches the workspace only through the reveal loop.
- The user is never blocked: every piece can be revealed, skipped, or fast-forwarded.
- Questions and grading are grounded only in the staged code and its contract.
- Each revealed piece produces a Knowledge Anchor that passes the `ContractValidator`.
- Learning evidence from questions feeds the existing Learning State Engine.

**Non-goals (v1)**
- Intercepting code written by other agents (Copilot, Kiro, Antigravity). See §14.
- Grading as an exam or certification. Scores are guidance (`02-technical-specifications.md` §8).
- Persisting hidden code across editor restarts (P1, §13).
- Multi-user or classroom sessions.

## 4. User experience

### 4.1 Example walkthrough

> **User:** `@coachela add a zero-division guard and a modulo function to the calculator`
>
> **CoachELA:** I've prepared a solution in **3 pieces**: (1) guard in `divide`, (2) new `modulo` function, (3) tests. Mode: *Balanced*. Start?
>
> **Piece 1 of 3 — guard in `divide`** (`src/calculator.ts`)
> *Prediction:* Right now, what does `divide(5, 0)` return in JavaScript? (a) throws (b) `Infinity` (c) `NaN` (d) `0`
>
> **User:** (c)
>
> **CoachELA:** Not quite: it returns `Infinity`, which silently flows into later math. *Nudge:* the fix should make that case impossible to miss. How would you signal it to the caller?
>
> **User:** throw an error
>
> **CoachELA:** Yes. Here's piece 1 *(diff + Why Stack)*. **[Apply]** **[Show me again later]**
>
> …piece 2 opens with a skeleton (`export function modulo(a: number, b: number): number { /* ? */ }`) because the user's mastery of *input validation* is now higher…

### 4.2 Entry points

| Surface | Status | Notes |
|---|---|---|
| Chat participant `@coachela` | New (P0) | Primary. Lives in the editor's chat panel. CoachELA renders its own messages and never streams raw model output to the user. |
| Coach sidebar webview | Existing (P0) | Same session engine; required for editors without the chat API. |
| `CoachELA: Start New Task` command | Existing | Opens a session in the sidebar. |

### 4.3 Session controls (always visible)

`Answer` · `Hint` · `Reveal` · `Skip question` · `Write it myself` (P1) · `Pause` · `Switch mode` · `Abandon session`

## 5. Teaching modes

The mode decides **whether** a piece gets a question. The scaffolding ladder (§8) decides **how much help** follows the answer.

| Mode | Question policy | End of session |
|---|---|---|
| **Teach me** | Every piece gets a question, starting at ladder level L0. | Recap quiz on weakest concepts. |
| **Balanced** (default) | Question only when a piece's concepts have mastery < 0.6 or a recorded misconception; otherwise auto-reveal with Why Stack. | Recap of skipped and missed concepts. |
| **Fast** | No per-piece questions; all pieces revealed with Why Stack for approval. | One prediction question on the most central piece. |

Mode is a setting (`coachela.revealMode`) and can be changed mid-session.

## 6. Pipeline

```mermaid
flowchart TD
  I[Intake + Intent] --> A[Repository Analyst]
  A --> S[Solution Agent: full multi-file solution]
  S --> D[Decomposer: ordered pieces]
  D --> V1[Per-piece Explainability + ContractValidator]
  V1 --> SV[(Staging Vault)]
  SV --> O{Session overview: titles only}
  O --> L[Reveal loop per piece]
  L --> Q[Question Agent]
  Q --> U[User answer]
  U --> G[Answer Grader]
  G --> P[Reveal Policy: deterministic]
  P -->|hint / skeleton / fill-in| U
  P -->|reveal| R[Show diff + Why Stack]
  R --> AP{Apply?}
  AP -->|yes| W[Apply piece to workspace]
  W --> C{Checkpoint piece?}
  C -->|yes| T[Verify: build/tests with approval]
  C -->|no| L
  T --> L
  L -->|all pieces done| X[Recap + Complete]
```

### 6.1 Solution generation

The Solution Agent (evolution of today's `CodeAgent`) receives the goal, the context pack, and the relevant files, and returns the **complete new content of every file it changes**, as schema-constrained JSON. Limits: at most 8 files and 2,000 changed lines per session; larger requests are split into multiple sessions with the user's agreement. Files are never truncated (same rule as `MAX_CODE_CONTEXT_CHARS`).

### 6.2 Decomposition

The Decomposer turns the solution into pieces.

1. **Mechanical diff first.** Compute per-file diffs between workspace and staged content (`buildUnifiedDiff`), then group hunks by enclosing symbol using the AST engine.
2. **Model grouping second.** A model call may merge or reorder groups into teachable units, but may not invent or alter code: every piece must be a subset of the mechanical hunks, and together the pieces must cover all hunks exactly once. This is checked deterministically.
3. **Ordering.** Topological order on the dependency graph between pieces (types → helpers → core logic → wiring → tests). Ties broken by the model's suggested teaching order.
4. **Size.** Target 5–40 changed lines per piece. A single symbol larger than 40 lines stays one piece and gets a skeleton-first question.
5. **Checkpoints.** A piece is a *checkpoint* when the workspace is expected to build after applying it and all earlier pieces. The Decomposer marks checkpoints; verification only runs at checkpoints so intermediate states that cannot compile do not trigger failures.

### 6.3 Per-piece contracts

Each piece gets its own Explainability Contract, produced from that piece's diff only, and must pass the `ContractValidator` before the session starts (existing retry-with-feedback rule, max 2 retries). A session whose pieces cannot all be validated does not start; the user sees which piece failed and why.

## 7. Questions and grading

### 7.1 Question types

| Type | Example | Grading |
|---|---|---|
| **Predict (multiple choice)** | "What does `divide(5, 0)` return now?" | Deterministic answer key. |
| **Predict (value)** | "What will `modulo(-7, 3)` return after this change?" | Deterministic; key verified by execution where possible (§7.3). |
| **Locate** | "Which file should the guard go in?" (choose from changed files) | Deterministic. |
| **Order** | "Put these three steps of `login()` in order." | Deterministic. |
| **Fill-in** | Piece shown with 1–3 key lines blanked. | Normalized string match, then model judgment on near-misses. |
| **Explain** | "Why throw instead of returning `NaN`?" | Model judgment against the piece's Why Stack (§7.2). |
| **Write it myself** (P1) | User writes the piece in a scratch editor. | Tests/sandbox comparison with the staged piece. |

The Question Agent prefers deterministically gradable types; at most one in three questions in a session may be **Explain**.

### 7.2 Grounded grading

- The grader receives only: the question, the answer key or the piece's Why Stack, the piece diff, and the user's answer. It never receives other pieces or the rest of the workspace.
- Output is one of `correct` / `partial` / `incorrect` / `skipped`, with a one-sentence reason shown to the user. This rubric is new; it is defined here and applies to every question type.
- A model-judged `incorrect` is always shown with the reason and a **"I think my answer was right"** control. Disputes are logged as evaluation data and downgrade the result to `partial`, never upgrade a miss into a penalty.

### 7.3 Answer-key integrity

Answer keys produced by a model can be wrong. For **Predict (value)** questions, when the piece is a checkpoint and a test harness exists, the key is confirmed by running the expression in the sandbox (`SandboxManager`, approval required). Unconfirmed keys are labelled *"expected answer (not executed)"* in the feedback.

## 8. Scaffolding ladder

| Level | Shown to the user | Entered when |
|---|---|---|
| **L0 Ask** | Question only, no code. | Start of a questioned piece. |
| **L1 Nudge** | A conceptual hint, still no code. | First `incorrect`, or `Hint`. |
| **L2 Skeleton** | Signatures and structure, bodies hidden. | Second `incorrect`, or `partial` on an Explain question. |
| **L3 Fill-in** | The piece with 1–3 key lines blanked. | After L2, or by request. |
| **L4 Reveal** | Full piece diff + Why Stack + Apply. | `correct` answer, `Reveal`, or after L3. |

Rules:
- The ladder is **deterministic** (Reveal Policy), driven by grades, the mode, and mastery. No model decides when code is shown.
- `Reveal` and `Skip question` are always available, at every level, with no confirmation dialog.
- A piece reaches L4 within at most 4 user actions regardless of answers.

## 9. Staging Vault

```ts
type StagedSession = {
  sessionId: string;
  taskId: string;
  goal: string;
  mode: "teach" | "balanced" | "fast";
  provider: string;                       // e.g. "anthropic:claude-opus-5-5"
  baseSnapshot: Record<string, string>;   // file path → content hash at generation time
  files: StagedFile[];
  pieces: Piece[];
  cursor: number;                         // index of the current piece
  status: "ready" | "active" | "paused" | "stale" | "complete" | "abandoned";
  createdAt: string;
};

type StagedFile = { path: string; originalContent: string; stagedContent: string };

type Piece = {
  id: string;
  order: number;
  title: string;
  file: string;
  hunks: string[];                        // ids of mechanical hunks this piece covers
  diff: string;
  dependsOn: string[];
  checkpoint: boolean;
  contract: ExplainabilityContract;       // validated before the session starts
  question?: Question;
  attempts: Attempt[];
  level: "L0" | "L1" | "L2" | "L3" | "L4";
  state: "hidden" | "questioning" | "revealed" | "applied" | "skipped";
};

type Question = {
  id: string;
  type: "predict-choice" | "predict-value" | "locate" | "order" | "fill-in" | "explain";
  prompt: string;
  choices?: string[];
  answerKey?: string;
  keyVerified: boolean;
  conceptIds: string[];
};

type Attempt = {
  answer: string;
  grade: "correct" | "partial" | "incorrect" | "skipped";
  reason: string;
  disputed: boolean;
  at: string;
};
```

Rules:
- Staged content lives in extension-host memory only in v1. It is never written to the workspace, logs, telemetry, or the audit log, and never sent to the webview before its piece reaches L2 or above (and then only the parts that level allows).
- Abandoning a session discards the vault. Applied pieces stay in the workspace and keep their anchors; `DiffManager` undo still works per piece.

## 10. Applying pieces and workspace drift

- **Apply** is the write approval for that piece (`05-multi-agent-architecture.md` §4: writes always show a diff and ask). Applying goes through `DiffManager` exactly as today.
- Before applying, CoachELA compares the target file with `baseSnapshot` plus already-applied pieces.
  - **Unchanged:** apply.
  - **Changed elsewhere in the file:** re-apply the piece's hunks by context match; on success, regenerate that piece's anchor range.
  - **Conflict:** the session becomes `stale`. The user chooses **Regenerate remaining pieces** (a new Solution Agent call with the current workspace, keeping applied pieces) or **Abandon**.
- If the user applied their own code via *Write it myself* (P1), remaining pieces are regenerated against it.

## 11. Learning State integration

| Session event | Learning event (existing `LearningEventKind`) |
|---|---|
| Question shown | `seen` |
| Predict / Locate / Order answered | `predicted` (payload: grade) |
| Explain answered | `explained` (payload: grade) |
| Fill-in or Write-it-myself completed | `modified` |
| Checkpoint verification passed after user applied | `tested` |
| `incorrect` grade with a stated wrong belief | `misconception-detected` (payload: the belief) |
| Question skipped | no event (absence of evidence, not negative evidence) |

Concept ids come from each piece's contract. Balanced mode reads mastery through `LearningStateEngine` before deciding whether to ask.

## 12. Agents and state machine changes

| Agent | Change |
|---|---|
| Code Agent | Becomes **Solution Agent**: multi-file, full-solution output. |
| Planner | Replaced by **Decomposer** (§6.2). |
| Explainability Agent | Runs per piece, on that piece's diff only. |
| Tutor Agent | Becomes **Question Agent**: produces one `Question` per questioned piece, grounded in the piece and its contract. |
| New: **Answer Grader** | §7.2. |
| New: **Reveal Policy** | Deterministic code, not an agent. §8. |
| Reviewer, Privacy Guard, Prompt-Injection Defense | Unchanged; run on the full staged solution before decomposition. |

```mermaid
stateDiagram-v2
  [*] --> Intake
  Intake --> Analyze
  Analyze --> GenerateSolution
  GenerateSolution --> Decompose
  Decompose --> ValidatePieces
  ValidatePieces --> Decompose: coverage or contract failure (retry ≤ 2)
  ValidatePieces --> SessionReady: all pieces valid
  SessionReady --> Questioning: piece needs a question
  SessionReady --> Revealed: piece auto-revealed
  Questioning --> Questioning: hint / scaffold (L1–L3)
  Questioning --> Revealed: correct / reveal / skip
  Revealed --> Applied: user applies
  Revealed --> SessionReady: "show me later" (moves to end)
  Applied --> Verify: checkpoint
  Applied --> SessionReady: next piece
  Verify --> SessionReady: passed / deferred
  Verify --> NeedsAttention: failed
  SessionReady --> Stale: workspace conflict
  Stale --> GenerateSolution: regenerate remaining
  SessionReady --> Recap: no pieces left
  Recap --> Complete
  NeedsAttention --> SessionReady: user resolves
  SessionReady --> Paused
  Paused --> SessionReady
  SessionReady --> Abandoned
```

The task budget (`TaskBudget`) covers generation, decomposition, contracts, questions, and grading. The budget timer pauses while waiting for user input.

## 13. Persistence

- **v1:** sessions are in memory. Closing the window or reloading the extension discards hidden pieces after a warning; applied pieces remain.
- **P1:** persist sessions, including staged content, in VS Code's per-workspace extension storage (local only, never synced), with a `CoachELA: Resume Session` command and delete controls consistent with `deleteWorkspaceData`. *(Implemented in R4: saved after every action to `workspaceState`, at most 5 kept, removed on complete or abandon; `CoachELA: Delete Saved Sessions`.)*

## 14. Model providers and other agents

- **Providers.** The session engine uses `LLMProviderGateway` and works with Anthropic, OpenRouter, and a planned **VS Code Language Model provider** (`vscode.lm`), which lets users with an editor-provided model subscription (for example GitHub Copilot) run CoachELA without an API key. That provider lacks enforced JSON output, so all JSON is validated as today and failures retry. The default `coachela.provider` becomes `auto`. *(R3 decision: `auto` tries an OpenRouter key first, then the built-in model, then an Anthropic key. This replaces the original "built-in model first, then a configured key" from `01-product-spec.md` §13.2.)* `vscode-lm` selects the built-in model explicitly.
- **Other agents (deferred).** A "bring your own agent" mode via an MCP server may later accept solutions from Copilot, Kiro, Antigravity, Claude Code, or Cursor through a `coachela.stage_solution` tool. Those agents can write files and show code in their own chat, so that mode cannot guarantee code stays hidden; it will be labelled as best-effort and is out of scope for v1.
- **Editor compatibility.** The chat participant needs the editor's chat API; VS Code forks may not provide it. The sidebar remains a complete surface everywhere. Minimum VS Code version for `vscode.chat` and `vscode.lm` is to be confirmed at implementation time and set in `engines.vscode`.

## 15. Privacy and safety

- Same outbound rules as today: Privacy Guard and prompt-injection scanning before every model call; secrets block generation.
- Questions, answers, and grades are stored locally as learning evidence; user answers are redacted with the existing event-payload redaction.
- No workspace write happens without an Apply action on a revealed piece. No command runs without approval (verification, sandbox key checks).
- Model output is never streamed directly to the user; CoachELA renders only what the current ladder level allows.

## 16. Failure handling

| Failure | Behavior |
|---|---|
| Solution generation fails | Session does not start; show the provider error; nothing staged. |
| Decomposition fails coverage check twice | Fall back to the mechanical pieces (§6.2 step 1), which always pass the coverage check. *(R2: changed from "one piece per file"; mechanical pieces are finer-grained and already validated.)* |
| A piece's contract fails validation after retries | Session does not start; report the piece and validator errors. |
| Question generation fails | Reveal the piece at L4 with its Why Stack; log the failure. |
| Grader fails or times out | Treat as `partial`, show the answer key or Why Stack, continue. |
| Checkpoint verification fails | Pause at `NeedsAttention`; offer the Debug workflow with the failing output, or Abandon. |
| Budget exhausted mid-session | Remaining pieces switch to Fast mode (no further model calls for questions or grading). |

## 17. Acceptance criteria

- No staged code reaches the workspace, the webview, logs, or telemetry before its piece reaches the level that shows it (automated test with a spy on all outbound channels).
- Piece coverage: pieces cover every mechanical hunk exactly once (property test on fixtures).
- Every piece's contract passes the `ContractValidator`.
- Every piece reaches L4 within 4 user actions in the worst case (state-machine test).
- After applying all pieces, workspace files equal the staged solution when no drift occurred (fixture test).
- Grader results on a hand-labelled set of answers agree with human labels ≥ 85% for Explain questions; deterministic types 100%.
- Median time from request to first question ≤ 60 s on the fixture projects with the default model.

## 18. Success metrics

| Metric | Target |
|---|---|
| Sessions completed (all pieces applied or deliberately skipped) | ≥ 70% |
| Sessions abandoned within the first two pieces | ≤ 15% |
| Share of pieces revealed via `Reveal` before any answer | tracked; > 50% in Teach mode signals questions are too hard or too slow |
| Correct-answer rate on recap questions vs. first attempt | +20 percentage points |
| Grade disputes upheld on review | ≤ 10% |

## 19. Rollout

| Step | Scope |
|---|---|
| **R1** ✅ | Solution Agent, mechanical decomposition, Staging Vault, Reveal Policy with L0/L1/L4, Predict-choice questions, sidebar only, Fast and Teach modes. |
| **R2** ✅ | Model-assisted decomposition, all deterministic question types, L2/L3 scaffolds, Balanced mode with mastery, Answer Grader for Explain, checkpoint verification. Open question §20.3 resolved as "ask" (no history counts as not mastered). |
| **R3** ✅ | `@coachela` chat participant, `vscode.lm` provider, workspace-drift regeneration (context-match rebase, then regenerate remaining pieces). Default provider `auto` (see §14). |
| **R4 (P1)** ✅ | Write-it-myself, session persistence and resume, sandbox-verified answer keys. *(R4 decisions: Write it myself is offered on checkpoint pieces only, because earlier pieces may not build on their own; a passing trial is shown next to CoachELA's version rather than applied. Key checks run in a temporary folder outside the workspace, not in `SandboxManager`, so hidden code never touches the workspace (§9); they run once per session after one approval while the session is ready, on any piece rather than checkpoints only; a key the run contradicts drops its question.)* |
| Later | MCP "bring your own agent" mode (best-effort). |

## 20. Open questions

1. Should Fast mode still require one Apply per piece, or allow "Apply all remaining"?
2. Should a skipped question be offered again in the end-of-session recap or the spaced review queue?
3. How should Balanced mode treat concepts with no learning history: ask (cautious) or reveal (fast)?
4. Do instructors need an export of question attempts (without code) as part of the mentor export in `01-product-spec.md` §7 P1?
5. Should the session overview show piece titles before starting, given titles can hint at answers?
