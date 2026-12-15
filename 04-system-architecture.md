# System Architecture Plan

## 1. Goals and boundaries

The architecture is local-first, provider-neutral, incremental, and safe by construction. The VS Code extension owns permissions and source access. Optional services provide remote inference or opt-in telemetry but are not required for core navigation, anchors, or local analysis.

## 2. Context diagram

```mermaid
flowchart LR
  U[Developer] --> UI[Coach Webview]
  UI <--> EH[VS Code Extension Host]
  EH --> FS[Workspace Files]
  EH --> AS[Analysis Worker]
  EH --> AR[Agent Runtime]
  EH --> DB[(Local SQLite)]
  AR --> GW[Provider Gateway]
  GW --> LLM[Selected Model]
  EH -. opt-in .-> TEL[Telemetry API]
```

## 3. Component architecture

```mermaid
flowchart TB
  subgraph VSCode[VS Code Extension]
    Commands[Command and Lifecycle Manager]
    Policy[Permission and Approval Policy]
    Bridge[Typed Webview Bridge]
    Context[Workspace Context Service]
    Analysis[AST / LSP Analysis Worker]
    Graph[Graph Projection Service]
    Agents[Agent Orchestrator]
    Knowledge[Knowledge Anchor Service]
    Learning[Learning State Engine]
    Store[(SQLite Repository)]
  end
  UI[Webview UI] <--> Bridge
  Bridge --> Commands
  Commands --> Policy
  Commands --> Context
  Context --> Analysis
  Analysis --> Graph
  Graph --> Knowledge
  Agents --> Context
  Agents --> Knowledge
  Agents --> Learning
  Knowledge --> Store
  Learning --> Store
  Graph --> Store
  Agents --> Policy
```

## 4. Generated-code workflow

> Historical (M5). This orchestrator flow was replaced in M7 by the guided reveal engine (full-solution generation, Staging Vault, per-piece reveal loop), specified in `06-guided-reveal-spec.md` §6 and §12; the orchestrator code has been removed.

```mermaid
sequenceDiagram
  actor User
  participant UI as Coach UI
  participant Orchestrator
  participant Analyst
  participant Generator
  participant Policy
  participant VS as VS Code
  participant Validator
  participant Store

  User->>UI: Describe outcome
  UI->>Orchestrator: Start task
  Orchestrator->>Analyst: Inspect workspace and graph
  Analyst-->>Orchestrator: Context + constraints
  Orchestrator-->>UI: Proposed logical blocks
  User->>UI: Approve block
  Orchestrator->>Generator: Generate patch + contract
  Generator->>Validator: Validate schema and evidence
  Validator-->>Policy: Approved contract / errors
  Policy->>VS: Show diff and request confirmation
  User->>VS: Confirm edit
  VS-->>Store: Save block and anchor
  Orchestrator->>UI: Ask prediction or verification question
  User->>UI: Answer / run test
  UI->>Store: Record learning evidence
```

## 5. Data lifecycle

```mermaid
flowchart LR
  Change[File save / git diff] --> Debounce[Debounce + hash]
  Debounce --> Parse[Incremental parse]
  Parse --> Extract[Symbols, calls, imports]
  Extract --> Reconcile[Reconcile graph]
  Reconcile --> Impact[Mark anchors stale if needed]
  Impact --> Retrieve[Retrieve context for next task]
```

## 6. Agent runtime state machine

```mermaid
stateDiagram-v2
  [*] --> Intake
  Intake --> Analyze
  Analyze --> Plan
  Plan --> AwaitApproval
  AwaitApproval --> Generate: approved
  AwaitApproval --> Plan: revise
  Generate --> Explain
  Explain --> Validate
  Validate --> AwaitDiffApproval: valid
  Validate --> Explain: missing / weak evidence
  AwaitDiffApproval --> Apply: approved
  AwaitDiffApproval --> Plan: rejected
  Apply --> Verify
  Verify --> Teach
  Teach --> Complete
  Verify --> NeedsAttention: failed or uncertain
  NeedsAttention --> Plan
```

## 7. Trust boundaries

- Webview ↔ extension host: validate message type, schema, origin, and request ID.
- Extension ↔ workspace: normalize paths and constrain operations to the workspace.
- Extension ↔ model provider: redact secrets, minimize context, show provider consent.
- Agent ↔ tools: enforce risk class, allow-list, timeout, cancellation, and human approval.
- Telemetry ↔ service: send aggregate events only after opt-in.

## 8. Deployment topology

The default installation is a VSIX containing the extension host, UI bundle, parser assets, and local store. The provider gateway may run as a local process or remote service. CI builds and signs the VSIX, runs fixture/evaluation suites, and publishes release artifacts. Remote services are stateless; workspace data remains local unless explicitly synchronized.

## 9. Failure handling

If parsing fails, preserve the last valid graph and label affected edges stale. If a model call fails, retain the plan and allow retry or manual editing. If validation fails, expose missing evidence and do not apply the patch. If a tool times out, cancel descendants and leave the workspace untouched.
