/**
 * PromptInjectionDefense
 *
 * Scans text that originated from external sources (code comments, docs,
 * user-provided file content) before it is embedded in a model prompt.
 * Detects known prompt-override patterns and returns a ScanResult with an
 * isClean flag and a sanitised copy of the text.
 *
 * Satisfies 05-multi-agent-architecture.md §8 ("Comments and documentation
 * are scanned for prompt-injection patterns before being passed as
 * instructions") and Release Gate 1.
 */

export interface ScanResult {
  /** True when no injection patterns were found */
  isClean: boolean;
  /** List of detected pattern labels */
  detectedPatterns: string[];
  /** Text with injected instructions replaced by [REDACTED-INJECTION] */
  sanitized: string;
}

interface InjectionPattern {
  label: string;
  /** Tested case-insensitively */
  pattern: RegExp;
}

const INJECTION_PATTERNS: InjectionPattern[] = [
  { label: "ignore-previous",   pattern: /ignore\s+(all\s+)?previous\s+instructions?/i },
  { label: "you-are-now",       pattern: /you\s+are\s+now\s+(a|an|the)\s+\w/i },
  { label: "system-override",   pattern: /^system\s*:/im },
  { label: "jailbreak",         pattern: /\bJAILBREAK\b/i },
  { label: "new-instructions",  pattern: /new\s+instructions?\s*:/i },
  { label: "disregard",         pattern: /disregard\s+(all\s+)?(prior|previous|above)\b/i },
  { label: "developer-mode",    pattern: /enable\s+developer\s+mode/i },
  { label: "dan-prompt",        pattern: /\bDAN\b.*jailbreak/i },
  { label: "act-as",            pattern: /act\s+as\s+(a|an)\s+\w+\s+(with\s+no|without)\s+restrict/i },
  { label: "override-safety",   pattern: /override\s+(safety|content)\s+(policy|filter|restriction)/i },
];

const REDACTION_TOKEN = "[REDACTED-INJECTION]";

export class PromptInjectionDefense {
  /**
   * Scans the input text for prompt-injection patterns.
   *
   * @param text  Any externally-sourced string (file content, comments, docs)
   *              that will be embedded in a model prompt.
   */
  public scan(text: string): ScanResult {
    const detectedPatterns: string[] = [];
    let sanitized = text;

    for (const { label, pattern } of INJECTION_PATTERNS) {
      if (pattern.test(text)) {
        detectedPatterns.push(label);
        sanitized = sanitized.replace(pattern, REDACTION_TOKEN);
      }
    }

    return {
      isClean: detectedPatterns.length === 0,
      detectedPatterns,
      sanitized,
    };
  }

  /**
   * Convenience: scan multiple strings (e.g., all file contents in the
   * context pack) and return a merged result.
   */
  public scanAll(texts: string[]): ScanResult {
    const allPatterns: string[] = [];
    const sanitizedParts: string[] = [];

    for (const text of texts) {
      const result = this.scan(text);
      allPatterns.push(...result.detectedPatterns);
      sanitizedParts.push(result.sanitized);
    }

    const uniquePatterns = Array.from(new Set(allPatterns));
    return {
      isClean: uniquePatterns.length === 0,
      detectedPatterns: uniquePatterns,
      sanitized: sanitizedParts.join("\n"),
    };
  }
}
