# Product Requirements Document

## 1. Product summary

AI Coding Coach is a VS Code extension that helps users build real projects with AI while preserving critical thinking. It generates or modifies code in small logical blocks, explains the exact role of each block in the current project, visualizes dependencies, asks the user to predict behavior, and tracks whether the user can explain the result.

The product is for beginners, intermediate developers, and college students who want acceleration without becoming dependent on unexplained output.

## 2. Problem

AI coding tools optimize for a working diff. Users often accept large changes without understanding:

- what each block does;
- why it belongs at that location;
- which alternatives were rejected;
- what assumptions and risks exist;
- what would break if it changed; and
- how the block participates in the system.

The resulting “grey area” appears during debugging, code review, interviews, exams, and maintenance.

## 3. Vision and value proposition

**Vision:** the project and developer become more capable together.

**Promise:** every meaningful AI contribution leaves behind an understandable, testable, project-specific explanation and a path for the developer to verify it.

## 4. Personas and jobs-to-be-done

| Persona | Need | Evidence of success |
|---|---|---|
| Beginner | Build safely and understand fundamentals | Can explain a changed block in plain language |
| Intermediate developer | Move faster without losing architectural context | Can review trade-offs and debug generated code |
| College student | Learn by building authentic projects | Can answer “why” and “what if” questions independently |
| Mentor/instructor | See where a learner is confused | Learning state and anchor review identify gaps |

## 5. Core experience

1. User states an outcome in chat or selects a code region.
2. Coach inspects repository context, symbols, tests, and conventions.
3. Coach proposes a plan split into logical blocks.
4. User approves a block or asks for clarification.
5. Coach applies a minimal patch in a reviewable workspace edit.
6. Coach creates a Knowledge Anchor with a five-part Why Stack.
7. User predicts a behavior, edits a safe sandbox, runs a test, or answers a question.
8. Coach updates learning state and records unresolved uncertainty.

> **Planned change:** `06-guided-reveal-spec.md` replaces steps 3–7 with a guided reveal: the coach generates the complete solution first, keeps it hidden, and releases it piece by piece, asking a question before each piece and adapting the help it gives to the answer.

## 6. Knowledge Anchor

An anchor is a durable, expandable explanation attached to a symbol, range, file, API, test, or architecture edge.

Every anchor should answer:

| Question | Required content |
|---|---|
| What? | What the block does |
| Why? | The project goal it serves |
| Why here? | Why this file, layer, or execution point |
| Why not? | Important alternative and trade-off |
| What breaks? | Failure mode, invariant, or observable consequence |

Anchors also include concept tags, prerequisites, evidence, confidence, a hands-on prompt, and links to source and tests.

## 7. Functional requirements

### P0 — must have

- Workspace-aware chat and task decomposition.
- Human approval before file writes, command execution, dependency installation, or external sharing.
- Logical-block generation with reviewable diffs.
- AST and symbol analysis for supported languages.
- Knowledge Anchors attached to every accepted logical block.
- Explainability Contract validation before an agent reports completion.
- Learning State Engine tracking exposure, prediction, practice, confidence, and demonstrated understanding.
- Project graph showing files, symbols, APIs, tests, data stores, and dependencies.
- Local-first persistence with export/delete controls.

### P1 — should have

- Safe “what-if” sandbox for experiments.
- Anchor review mode and spaced review prompts.
- Multiple model providers through one gateway.
- Instructor/mentor export without source code by default.
- Debugging workflow that maps an error to relevant anchors and graph edges.

### P2 — could have

- Team knowledge graph and shared architecture decisions.
- IDE support beyond VS Code.
- Repository-specific curriculum generation.
- Voice explanations and accessibility-focused learning modes.

## 8. Non-functional requirements

- Extension activation under 500 ms for a small workspace and no blocking scan on startup.
- Incremental analysis; never rescan the entire repository after every keystroke.
- Safe failure: no AI-generated write is applied without a visible diff and approval.
- Secrets and source remain local unless the user explicitly selects a remote provider.
- Deterministic schema validation for agent outputs.
- Accessible webviews, keyboard navigation, reduced-motion support, and readable explanations.

## 9. Success metrics

| Metric | Initial target |
|---|---:|
| Accepted AI blocks with valid anchors | ≥ 95% |
| Anchors with all five Why Stack fields | ≥ 90% |
| Users correctly explaining a sampled block | +25 percentage points after 4 weeks |
| Generated changes reverted due to misunderstanding | −30% |
| Median time from request to approved block | ≤ 90 seconds |
| User-reported confidence before/after review | +1 point on a 5-point scale |
| Critical safety incidents from autonomous actions | 0 |

## 10. UX surfaces

- Coach panel: conversation, plan, approval controls, questions, and progress.
- Inline anchor decorations: expandable explanation beside code.
- Anchor explorer: filter by file, concept, confidence, or review status.
- Living architecture map: graph with data flow and execution paths.
- Learning dashboard: concept coverage, uncertainty, review queue, and evidence.
- Diff review: generated change, rationale, tests, and risks in one view.

## 11. Out of scope for v1

Fully autonomous production deployment, replacing a formal code review, grading students automatically, guaranteeing correctness, and storing raw source in a hosted service by default.

## 12. Key risks and mitigations

- **False confidence:** require evidence, counterexamples, and prediction tasks.
- **Explanation drift:** regenerate or invalidate anchors when referenced code changes.
- **Overwhelming UX:** progressive disclosure and one meaningful question per block.
- **Model hallucination:** AST/test evidence, typed contracts, and explicit uncertainty.
- **Privacy concerns:** local-first mode, redaction, provider controls, and audit log.
- **Adoption friction:** free start without an API key, cost shown before model calls, and a Fast mode for experienced developers (see §13).

## 13. Adoption and distribution

Goal: anyone in the target personas can install CoachELA in any VS Code–based editor and complete a first learning session within 2 minutes, without paying or creating an account.

### 13.1 Principles

1. **Free to start.** A first session must not require an API key, a sign-up, or payment.
2. **Never in the way.** Experienced developers must be able to get code at normal speed; the coaching must be skippable at every step (`06-guided-reveal-spec.md` §8).
3. **Available where developers already are.** Every VS Code–based editor, not only VS Code.
4. **Trust is visible.** Local-first by default, open source, plain-language privacy, no telemetry without opt-in.
5. **Complements, not replaces.** Positioned for use alongside existing IDE agents, for when the user wants to understand what is being built.

### 13.2 Default configuration

| Setting | Default | Rationale |
|---|---|---|
| `coachela.provider` | `auto` | Uses the editor's built-in language model (`vscode.lm`, e.g. GitHub Copilot, including its free tier) when available; otherwise asks for an Anthropic or OpenRouter key; offline mock remains available for demos. |
| `coachela.revealMode` | `balanced` | Questions only where the user lacks mastery; Fast is one click away and remembered per workspace. |
| Default model | **Decision pending** | Most capable model (higher quality, higher cost) vs. a cheaper model (wider reach). Decide from an evaluation on the fixture projects comparing correctness, Why Stack validity, question quality, latency, and cost per session. |
| `coachela.explanationLanguage` | follows VS Code display language | Explanations, questions, and feedback in the user's language; code and identifiers unchanged. |
| Telemetry | off | Opt-in only (already `telemetryOptIn: false`). |
| First run | sample-project walkthrough | Opens the TypeScript calculator fixture and starts a Teach-mode session. |

### 13.3 Requirements

**P0 — before public launch**
- `auto` provider selection and a `vscode.lm` provider (`06-guided-reveal-spec.md` §14).
- Estimated cost shown before each session when a paid provider is used (`02-technical-specifications.md` §9).
- Visible progress while the model generates; first question within 60 s on fixture projects.
- First-run sample-project walkthrough.
- Published to both the **VS Code Marketplace** and **Open VSX** (used by VS Code–based editors such as Cursor, Windsurf, and VSCodium); confirm which marketplace each target editor uses before launch.
- Sidebar works fully in editors without the chat or language-model APIs.
- Credibility fixes: consistent package names and repository URLs, README with a short demo recording of the ask → hint → reveal loop, one-page privacy statement.

**P1**
- `coachela.explanationLanguage` setting.
- Tree-sitter parsing with Java and C/C++ support in addition to TypeScript/JavaScript and Python.
- Instructor export of learning progress and question attempts, without source code (§7 P1).
- Shareable session recap (concepts learned, misconceptions corrected), generated locally; the user decides whether to share it.

**Explicitly avoided**
- Streaks, points, or leaderboards that reward activity over understanding.
- Any account, sign-up, or hosted service required for core use.

### 13.4 Adoption metrics

| Metric | Initial target |
|---|---:|
| Installs that complete a first session | ≥ 50% |
| Median time from install to first question | ≤ 2 minutes |
| First sessions started without an API key | tracked (validates the free-start path) |
| Users active again within 7 days of first session | ≥ 30% |
| Uninstalls within 24 hours of install | ≤ 20% |

Metrics come only from users who opted in to telemetry, plus marketplace install and uninstall counts.
