# AI Coding Coach — Documentation Pack

This pack specifies a buildable VS Code extension that generates software while transferring understanding to the developer. It treats generated code as a learning event: every logical block is explained, connected to the project, tested, and converted into a Knowledge Anchor that the developer can recall and defend.

## Documents

1. [Product Spec](./01-product-spec.md) — product vision, users, scope, requirements, success metrics, and experience.
2. [Technical Specifications](./02-technical-specifications.md) — VS Code implementation, AST analysis, contracts, data models, APIs, security, and testing.
3. [Implementation Plan](./03-implementation-plan.md) — milestones, sequencing, tasks, acceptance criteria, and delivery risks.
4. [System Architecture Plan](./04-system-architecture.md) — components, data flow, deployment topology, and Mermaid diagrams.
5. [Multi-Agent Architecture](./05-multi-agent-architecture.md) — agent roles, inputs, outputs, tools, guardrails, and workflows.

## Suggested repository structure

```text
ai-coding-coach/
├─ apps/
│  └─ vscode-extension/
├─ packages/
│  ├─ contracts/              # versioned schemas and API types
│  ├─ ast-engine/             # parsing, symbols, dependency graph
│  ├─ knowledge-engine/       # anchors, learning state, retrieval
│  ├─ explainability/         # Explainability Contract validation
│  ├─ agent-runtime/          # orchestrator and specialized agents
│  ├─ evaluation/             # automated quality and pedagogy evals
│  └─ test-fixtures/          # representative projects and snapshots
├─ services/
│  ├─ inference-gateway/
│  └─ telemetry-api/
├─ docs/                      # this documentation pack
├─ .github/workflows/
├─ package.json
├─ pnpm-workspace.yaml
└─ README.md
```

## Product principles

- Explain before or alongside execution, not only after generation.
- Teach project-specific reasoning, not generic documentation.
- Keep the developer in control of file changes, commands, and data sharing.
- Prefer small, reviewable logical blocks over opaque bulk generation.
- Measure understanding and confidence, not just code acceptance.

## Proposed initial stack

TypeScript, VS Code Extension API, Tree-sitter or language-server-compatible parsers, a local SQLite store, Mermaid-rendered webviews, a provider-neutral LLM gateway, Vitest, Playwright, and GitHub Actions.
