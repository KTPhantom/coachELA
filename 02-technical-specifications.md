# Technical Specifications

## 1. Technology choices

- **Extension:** TypeScript, VS Code Extension API, Node.js runtime.
- **UI:** React or Preact webviews with a message bridge and strict CSP.
- **Analysis:** Tree-sitter for uniform syntax coverage plus VS Code Language Server Protocol data when available.
- **Storage:** SQLite via a local extension service; JSON export for portability.
- **Graph:** relational edges first; optional in-memory graph projection for visualization.
- **AI:** provider-neutral gateway with streaming, structured JSON output, retries, budget limits, and model capability metadata.
- **Testing:** Vitest/unit, Playwright/extension UI, fixture repositories, contract tests, and evaluation datasets.

## 2. Extension boundaries

```text
VS Code host
  ├─ Extension host: commands, workspace edits, secrets, lifecycle
  ├─ Analysis worker: parsing, symbols, graph, change impact
  ├─ Agent runtime: planning, generation, explanation, verification
  ├─ Local store: anchors, events, learning state, settings
  └─ Webview UI: coach, anchors, graph, review, learning dashboard
```

The webview never accesses the filesystem directly. It sends typed messages to the extension host. The extension host authorizes operations and mediates all tools.

## 3. Explainability Contract

Each agent task that changes code must return a contract object before completion:

```ts
type ExplainabilityContract = {
  taskId: string;
  blockId: string;
  change: { files: string[]; diffHash: string; summary: string };
  whyStack: {
    what: string; why: string; whyHere: string;
    whyNot: string; whatBreaks: string;
  };
  concepts: Array<{ id: string; name: string; prerequisiteIds: string[] }>;
  assumptions: string[];
  evidence: Array<{ kind: "ast"|"test"|"runtime"|"docs"; ref: string; claim: string }>;
  risks: Array<{ severity: "low"|"medium"|"high"; description: string; mitigation?: string }>;
  verification: Array<{ kind: "test"|"prediction"|"sandbox"|"review"; instruction: string }>;
  confidence: { level: "low"|"medium"|"high"; reasons: string[] };
};
```

The validator rejects missing fields, unsupported claims without evidence, vague “why” text, and references whose ranges no longer exist.

## 4. Data models

```ts
type KnowledgeAnchor = {
  id: string; workspaceId: string; blockId: string;
  source: { uri: string; start: Position; end: Position; symbol?: string };
  content: ExplainabilityContract;
  status: "active"|"stale"|"needs-review"|"archived";
  createdAt: string; updatedAt: string; version: number;
};

type LearningState = {
  conceptId: string; userId: string; workspaceId: string;
  exposure: number; recall: number; application: number;
  confidence: number; misconceptions: string[];
  nextReviewAt?: string; evidenceIds: string[]; updatedAt: string;
};

type GraphNode = {
  id: string; kind: "file"|"symbol"|"api"|"test"|"database"|"package";
  label: string; uri?: string; range?: Range; metadata: Record<string, unknown>;
};

type GraphEdge = {
  from: string; to: string;
  kind: "imports"|"calls"|"reads"|"writes"|"tested-by"|"renders"|"configures";
  evidence: string[];
};
```

## 5. Storage schema

Tables: `workspaces`, `files`, `symbols`, `graph_nodes`, `graph_edges`, `tasks`, `blocks`, `anchors`, `concepts`, `learning_states`, `evidence`, `events`, `settings`.

All records include `workspace_id`; event records include schema version, timestamp, correlation ID, and redaction status. Code content is not stored in telemetry by default.

## 6. Internal APIs

Commands: `coach.startTask`, `coach.explainSelection`, `coach.reviewDiff`, `coach.openAnchor`, `coach.runPrediction`, `coach.refreshGraph`, `coach.exportLearningData`.

Message envelopes:

```ts
type Message<T> = {
  type: string; requestId: string; schemaVersion: 1;
  payload: T;
};
```

Agent runtime interfaces:

```ts
interface Agent<I, O> {
  name: string;
  run(input: I, ctx: RunContext): Promise<O>;
}

interface Tool {
  name: string;
  risk: "read"|"sandbox"|"write"|"external";
  execute(args: unknown, ctx: ToolContext): Promise<unknown>;
}
```

## 7. AST and repository analysis

The analysis pipeline watches file saves and git changes, debounces events, parses only affected files, extracts symbols/imports/calls, resolves references through language services when available, and updates graph edges incrementally. It produces source ranges and evidence IDs so every explanation can point back to inspectable facts.

Unsupported or ambiguous syntax is represented as an uncertainty node rather than silently inferred.

## 8. Learning State Engine

Learning evidence is event-based: `seen`, `explained`, `predicted`, `modified`, `tested`, `recalled`, `misconception-detected`. A simple v1 score can use weighted recency:

```text
mastery = 0.25*recall + 0.25*application + 0.20*prediction
          + 0.15*explanation + 0.15*confidence
```

The score is guidance, not a grade. The engine schedules review when a concept is important, uncertain, stale, or connected to a changed block.

## 9. Security and privacy

- Use VS Code SecretStorage for provider credentials.
- Redact secrets, tokens, private keys, and environment values before model calls.
- Require explicit approval for network calls and writes.
- Display provider, model, files included, and estimated cost before remote inference.
- Use least-privilege tool permissions and per-task cancellation.
- Keep audit events local by default; allow opt-in anonymous product analytics.

## 10. Testing strategy

- Unit-test parsers, graph diffing, contract validation, redaction, scoring, and permissions.
- Contract-test every agent schema with malformed and adversarial outputs.
- Fixture-test anchor ranges across supported languages and formatting changes.
- End-to-end test task → plan → approval → patch → anchor → verification.
- Golden-test Mermaid graph projections and diff explanations.
- Evaluation set: correctness, completeness, specificity, uncertainty calibration, pedagogical usefulness, and user comprehension.
- Security tests: prompt injection in comments/docs, path traversal, secret exfiltration, malicious commands, and oversized workspaces.

## 11. Deployment and compatibility

Package as a VSIX through GitHub Actions. Support VS Code stable and a documented minimum version. Publish signed releases, maintain a changelog, use feature flags for experimental agents, and provide offline mode with local models or explanation-only functionality.
