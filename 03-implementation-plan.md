# Implementation Plan

## Delivery strategy

Build vertically: first establish a safe, useful single-block loop, then add graph depth, learning adaptation, and multi-agent sophistication. Every milestone ends with a usable demo and measurable acceptance criteria.

## Milestones

### M0 — Foundation and decisions (1 week)

- Create pnpm monorepo and TypeScript packages.
- Define schemas, message envelopes, logging policy, and provider interface.
- Create two fixture projects: TypeScript web app and Python API.
- Decide supported VS Code versions and initial language scope.

**Exit:** extension activates, commands are registered, CI runs lint/typecheck/test, and fixture projects load.

### M1 — Safe coach loop (2 weeks)

- Build coach webview and extension-host bridge.
- Implement workspace context reader and task planner.
- Implement diff preview, approval, cancellation, and undo.
- Add local settings and SecretStorage integration.

**Exit:** a user can request one change, review it, approve it, and revert it without leaving VS Code.

### M2 — Analysis and Knowledge Anchors (3 weeks)

- Add incremental parser worker and symbol extraction.
- Build file/symbol/call/import graph.
- Implement Anchor model and persistence.
- Generate and validate the Explainability Contract.
- Add inline decorations and anchor explorer.

**Exit:** every accepted code block produces a valid anchor linked to source ranges and evidence.

### M3 — Learning State Engine (2 weeks)

- Record learning events.
- Implement concept taxonomy and mastery heuristic.
- Add prediction questions, answer capture, and misconception flags.
- Add review queue and basic dashboard.

**Exit:** user interactions update concept state and the system schedules targeted review.

### M4 — Living architecture map and verification (3 weeks)

- Add graph webview with filters and path tracing.
- Add test discovery and evidence linking.
- Add sandbox what-if flow for safe edits.
- Add debugging workflow from error to relevant anchors.

**Exit:** user can trace a feature from entry point through code, data, and tests and verify a generated block.

### M5 — Specialized agents and quality (3 weeks)

- Introduce orchestrator, analyst, explainer, verifier, tutor, and reviewer agents.
- Add task state machine, retries, budgets, and human checkpoints.
- Add evaluation harness and red-team prompt-injection fixtures.

**Exit:** multi-agent workflow produces higher contract completeness than the baseline single-agent workflow without increasing unsafe actions.

### M6 — Beta hardening (2 weeks)

- Performance profiling and large-workspace indexing.
- Accessibility review and keyboard-only flows.
- Privacy/export/delete review.
- VSIX packaging, signed release, onboarding, documentation.

**Exit:** beta checklist passes, crash-free smoke tests pass, and pilot users complete comprehension tasks.

### M7 — Guided reveal (planned)

- Implement `06-guided-reveal-spec.md` in rollout steps R1–R4 (§19).

**Exit:** spec §17 acceptance criteria pass on the fixture projects.

### M8 — Public launch (planned)

- Implement `01-product-spec.md` §13.3 P0: `auto` provider with `vscode.lm`, cost estimate, first-run walkthrough, credibility fixes.
- Run the default-model evaluation (§13.2) and record the decision.
- Publish to the VS Code Marketplace and Open VSX.

**Exit:** a new user in VS Code and in one Open VSX editor completes a first session in ≤ 2 minutes without an API key (VS Code) or with one (other editors).

## Work breakdown by stream

| Stream | Main tasks |
|---|---|
| Extension shell | activation, commands, webviews, messages, cancellation |
| Analysis | parsing, symbols, references, incremental invalidation |
| Knowledge | anchors, evidence, stale detection, retrieval |
| Learning | concepts, events, scoring, review scheduling |
| Agents | schemas, orchestration, tools, approvals, budgets |
| UX | coach, diff, inline explanations, graph, dashboard |
| Trust | redaction, permissions, audit, prompt-injection defense |
| Quality | fixtures, evals, E2E, performance, accessibility |

## Definition of done for a generated block

- Patch is minimal and passes formatting/type checks where available.
- User saw the diff and approved the change.
- Contract includes all five Why Stack fields.
- At least one evidence item supports each material claim.
- Anchor range resolves to the current source.
- Verification instruction is actionable and completed or explicitly deferred.
- Risks and uncertainty are visible.

## Release gates

1. No critical security findings.
2. No unapproved file or command mutation in E2E tests.
3. ≥95% valid contracts on the evaluation set.
4. ≥90% anchor range resolution after common edits.
5. Median small-task latency under the agreed target.
6. Export and deletion verified on clean installations.

## Risks and contingency plans

- If Tree-sitter coverage is insufficient, fall back to language-server symbols and mark unresolved edges.
- If remote model latency is high, stream planning and explanation separately and cache analysis context.
- If users feel interrupted, offer “teach me”, “balanced”, and “fast with summary” modes while retaining anchors.
- If mastery scores are misleading, expose evidence and confidence rather than a single authoritative grade.
