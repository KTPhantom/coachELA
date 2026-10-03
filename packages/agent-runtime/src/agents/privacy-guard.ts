import type { AgentResult, RunContext } from "@codedrona/contracts";
import { AgentName } from "@codedrona/contracts";

export interface PrivacyGuardInput {
  /** The full context string about to be sent to an LLM */
  context: string;
  /** Caller agent name for tracing */
  callerAgent: string;
}

export interface SafeContextResult {
  /** The redacted context — safe to send to the model */
  safeContext: string;
  /** Number of redactions performed */
  redactionsCount: number;
  /** Human-readable list of pattern categories that were redacted */
  redactedCategories: string[];
  /** True if the context was blocked entirely (unrecoverable secret) */
  blocked: boolean;
}

/** Secret patterns and their category labels. */
const SECRET_PATTERNS: Array<{ label: string; pattern: RegExp; canRedact: boolean }> = [
  { label: "OpenAI API key",   pattern: /sk-[A-Za-z0-9]{32,}/g,                  canRedact: true  },
  { label: "AWS access key",   pattern: /AKIA[0-9A-Z]{16}/g,                      canRedact: true  },
  { label: "Generic bearer",   pattern: /Bearer\s+[A-Za-z0-9\-._~+/]{20,}/g,     canRedact: true  },
  { label: "Private key block",pattern: /-----BEGIN [A-Z ]+PRIVATE KEY-----/g,    canRedact: false },
  { label: "Env variable",     pattern: /[A-Z_]{4,}=["']?[A-Za-z0-9+/=._-]{8,}["']?/g, canRedact: true },
  { label: "GitHub PAT",       pattern: /ghp_[A-Za-z0-9]{36}/g,                  canRedact: true  },
  { label: "JWT token",        pattern: /eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g, canRedact: true },
];

const REDACTION_PLACEHOLDER = "[REDACTED]";

/**
 * PrivacyGuardAgent scans any outbound context string before it is sent to
 * a model provider.  It:
 *   1. Redacts recognisable secrets (API keys, env vars, JWTs, …)
 *   2. Blocks the request entirely if an unredactable secret (raw private key)
 *      is detected — the LLM call must NOT proceed.
 *
 * This satisfies 02-technical-specifications.md §9 and Release Gate 1.
 */
export class PrivacyGuardAgent {
  public name = AgentName.PRIVACY_GUARD;

  public async run(
    input: PrivacyGuardInput,
    _ctx: RunContext
  ): Promise<AgentResult<SafeContextResult>> {
    const start = Date.now();
    const result = this.scan(input.context);

    return {
      status: result.blocked ? "blocked" : "success",
      value: result,
      evidence: [],
      uncertainty: result.blocked
        ? ["Context contains unredactable private key material — LLM call blocked"]
        : [],
      mutations: [],
      trace: { agent: this.name, durationMs: Date.now() - start },
    };
  }

  /**
   * Pure synchronous scan — usable without the full AgentResult wrapper
   * for inline pre-flight checks inside other agents.
   */
  public scan(context: string): SafeContextResult {
    let safeContext = context;
    const redactedCategories: string[] = [];
    let blocked = false;

    for (const { label, pattern, canRedact } of SECRET_PATTERNS) {
      // Reset lastIndex for global regexps
      pattern.lastIndex = 0;
      if (pattern.test(safeContext)) {
        if (!canRedact) {
          blocked = true;
          redactedCategories.push(`${label} (BLOCKED — cannot redact)`);
          // Still redact visually so partial context is safer
          pattern.lastIndex = 0;
          safeContext = safeContext.replace(pattern, `[BLOCKED:${label.replace(/\s/g, "_").toUpperCase()}]`);
        } else {
          pattern.lastIndex = 0;
          safeContext = safeContext.replace(pattern, REDACTION_PLACEHOLDER);
          redactedCategories.push(label);
        }
      }
    }

    const redactionsCount = (safeContext.match(/\[REDACTED\]|\[BLOCKED:/g) ?? []).length;

    return {
      safeContext,
      redactionsCount,
      redactedCategories,
      blocked,
    };
  }
}
