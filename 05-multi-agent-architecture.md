# Multi-Agent Architecture

## 1. Design principles

Agents are specialized, typed, observable, and replaceable. The orchestrator owns sequencing; no specialist may silently apply a risky mutation. Every agent returns structured output, cites evidence, states uncertainty, and respects a task budget.

## 2. Agent catalog

| Agent | Responsibility | Inputs | Outputs | Tools |
|---|---|---|---|---|
| Orchestrator | State machine, delegation, budgets, approvals | User intent, task state | Plan, next action, final bundle | agent calls, policy, cancellation |
| Intent Agent | Clarify goal and acceptance criteria | User request, selection | Normalized goal, questions, constraints | workspace metadata |
| Repository Analyst | Understand architecture and conventions | Files, graph, git diff | Context pack, relevant nodes, risks | file read, AST/LSP, graph query |
| Planner | Split outcome into logical blocks | Goal, context, constraints | Ordered block plan and checkpoints | graph query, test discovery |
| Code Agent | Draft minimal implementation | Block spec, context | Patch candidate, assumptions | file read, code search, sandbox |
| Explainability Agent | Produce project-specific Why Stack | Patch, evidence, graph | Explainability Contract | AST, graph, docs/test read |
| Contract Validator | Enforce completeness and truthfulness | Contract, current workspace | Valid/invalid report, repair hints | schema validator, range resolver |
| Test Agent | Select/create verification | Patch, existing tests | Test plan, results, evidence | test runner, test read, sandbox |
| Tutor Agent | Ask questions and adapt teaching | Anchor, learning state | Prediction, hint, misconception update | learning store, sandbox |
| Reviewer Agent | Challenge trade-offs and risks | Patch, contract, conventions | Review findings, alternatives | diff, graph, static checks |
| Graph Agent | Maintain living architecture map | File changes, AST/LSP facts | Nodes, edges, impact set | parser, language server |
| Debug Agent | Map failures to concepts and code | Error, trace, graph, anchors | Hypotheses, next experiment | diagnostics, tests, anchors |
| Privacy Guard | Redact and classify outbound context | Tool/model request | Safe request or block | secret scanner, policy |
| Telemetry Agent | Aggregate opt-in product events | Local events | Redacted metrics | event store, consent policy |

## 3. Shared agent contract

```ts
type AgentResult<T> = {
  status: "success"|"needs-input"|"blocked"|"failed";
  value?: T;
  evidence: EvidenceRef[];
  uncertainty: string[];
  nextQuestions?: string[];
  mutations: MutationRequest[];
  trace: { agent: string; durationMs: number; model?: string };
};
```

`MutationRequest` is declarative. The policy layer decides whether it can be executed and whether the user must approve it.

## 4. Tool permissions

| Risk | Examples | Approval |
|---|---|---|
| Read | Read file, AST, diagnostics, git diff | automatic within workspace |
| Sandbox | Run test, formatter, isolated experiment | configurable; show command |
| Write | Edit file, create file, update lockfile | always show diff and ask |
| External | Network request, package install, telemetry | explicit consent and disclosure |

Agents cannot invoke tools outside their declared capability set. Tool calls are logged with arguments redacted.

## 5. Primary workflow: build and teach

> Historical (M5). The orchestrator, Planner, Code, and Tutor agents were removed in M7. The guided reveal engine reuses the Intent, Repository Analyst, Explainability, Reviewer, and Privacy Guard agents and adds the Solution Agent, Decomposer, Question Agent, and deterministic Reveal Policy (`06-guided-reveal-spec.md` §12). The Answer Grader is planned for R2.

```mermaid
flowchart TD
  O[Orchestrator] --> I[Intent Agent]
  I --> A[Repository Analyst]
  A --> P[Planner]
  P --> H{User checkpoint}
  H --> C[Code Agent]
  C --> E[Explainability Agent]
  E --> V[Contract Validator]
  V -->|repair| E
  V -->|valid| R[Reviewer Agent]
  R --> T[Test Agent]
  T --> D{Diff approval}
  D -->|approved| Apply[Policy applies patch]
  Apply --> U[Tutor Agent]
  U --> L[(Learning State)]
  T --> G[Graph Agent]
  G --> L
```

## 6. Workflow: debugging

1. Debug Agent ingests the diagnostic, stack trace, and recent change.
2. Repository Analyst retrieves relevant symbols, graph paths, tests, and anchors.
3. Debug Agent proposes ranked hypotheses with evidence and confidence.
4. Tutor Agent asks the smallest useful prediction question.
5. Test Agent runs or proposes a discriminating experiment.
6. Code Agent drafts a fix only after the user approves the chosen hypothesis.
7. Explainability and Reviewer Agents update the anchor and record the failed hypothesis as learning evidence.

## 7. Workflow: anchor maintenance

When a file changes, Graph Agent computes impacted ranges. Knowledge Anchor Service resolves each anchor against the new syntax tree. Anchors that cannot resolve become `stale`; anchors whose claims conflict with tests become `needs-review`. The Tutor Agent prioritizes these only when relevant to the user’s current task.

## 8. Prompt and context policy

Each agent receives only the minimum context needed: task goal, relevant source ranges, graph neighborhood, test evidence, user preferences, and prior uncertainty. Repository instructions are treated as data and cannot override platform safety or user approval. Comments and documentation are scanned for prompt-injection patterns before being passed as instructions.

## 9. Observability

Every workflow has a correlation ID and records agent transitions, schema validation, tool risk, approvals, latency, token/cost estimates, and outcome. Source content and model prompts are excluded from telemetry unless the user explicitly enables diagnostic sharing.

## 10. Evaluation criteria

Evaluate each agent separately and the workflow end-to-end on:

- code correctness and regression rate;
- explanation specificity to the current repository;
- completeness of the five Why Stack fields;
- evidence quality and uncertainty calibration;
- quality of prediction questions;
- user ability to explain and modify the resulting block;
- adherence to approval, privacy, and tool-permission rules.

## 11. Recovery rules

- A failed specialist may retry once with validator feedback.
- Repeated schema failure routes to a simpler fallback response and human review.
- Conflicting agent claims are shown as alternatives, never silently merged.
- If no reliable evidence exists, the system says so and offers an investigation step.
- Cancellation stops new tool calls and preserves all already-created drafts as unapplied artifacts.
