import type { KnowledgeAnchor } from "@codedrona/contracts";

export interface DiscoveredTestFile {
  /** Absolute or workspace-relative URI */
  uri: string;
  /** Inferred test framework */
  framework: "vitest" | "jest" | "pytest" | "unittest" | "unknown";
  /** Symbol names extracted from test declarations */
  testNames: string[];
}

export interface AnchorTestLink {
  anchorId: string;
  anchorFileUri: string;
  anchorSymbol?: string;
  /** Test files whose name or symbol overlaps with the anchor's source */
  matchedTests: DiscoveredTestFile[];
  /** EvidenceRef-compatible objects ready to merge into the anchor's evidence */
  evidenceRefs: Array<{
    kind: "test";
    ref: string;
    claim: string;
  }>;
}

/**
 * TestDiscoveryService scans a list of file URIs for test files and links
 * test evidence back to KnowledgeAnchors.
 *
 * In M4 it operates over in-memory strings (no real FS I/O) so it is fully
 * unit-testable. The extension host feeds it file URIs + content from the
 * workspace; the service returns structured evidence links.
 */
export class TestDiscoveryService {
  // Patterns that identify a test file
  private static readonly TEST_FILE_PATTERNS = [
    /\.test\.[tj]sx?$/i,
    /\.spec\.[tj]sx?$/i,
    /test_[^/]+\.py$/i,
    /_test\.py$/i,
  ];

  // Patterns that identify a test declaration line
  private static readonly TEST_DECL_PATTERNS = [
    /(?:it|test|describe)\s*\(\s*['"`]([^'"`]+)['"`]/,  // vitest/jest
    /def\s+(test_\w+)\s*\(/,                              // pytest
  ];

  /**
   * Returns true when the URI matches a known test file naming convention.
   */
  public isTestFile(uri: string): boolean {
    return TestDiscoveryService.TEST_FILE_PATTERNS.some((p) => p.test(uri));
  }

  /**
   * Analyses a file's content to extract individual test names.
   * Handles TypeScript/JavaScript (vitest/jest) and Python (pytest) patterns.
   */
  public extractTestNames(uri: string, content: string): string[] {
    const names: string[] = [];
    for (const line of content.split("\n")) {
      for (const pattern of TestDiscoveryService.TEST_DECL_PATTERNS) {
        const m = line.match(pattern);
        if (m) names.push(m[1]);
      }
    }
    return names;
  }

  /**
   * Given a map of uri → content, returns only the entries that look like
   * test files along with their extracted test names and inferred framework.
   */
  public discoverTestFiles(
    files: Map<string, string>
  ): DiscoveredTestFile[] {
    const result: DiscoveredTestFile[] = [];
    for (const [uri, content] of files.entries()) {
      if (!this.isTestFile(uri)) continue;
      result.push({
        uri,
        framework: this._inferFramework(uri, content),
        testNames: this.extractTestNames(uri, content),
      });
    }
    return result;
  }

  /**
   * Links discovered test files to KnowledgeAnchors by matching:
   *   1. Test file URI contains the anchor's source file base name, OR
   *   2. A test name contains the anchor's source symbol name.
   *
   * Returns one AnchorTestLink per anchor that has at least one match.
   */
  public linkTestsToAnchors(
    anchors: KnowledgeAnchor[],
    testFiles: DiscoveredTestFile[]
  ): AnchorTestLink[] {
    const links: AnchorTestLink[] = [];

    for (const anchor of anchors) {
      const anchorBase = this._baseName(anchor.source.uri);
      const anchorSymbol = anchor.source.symbol?.toLowerCase() ?? "";

      const matched: DiscoveredTestFile[] = [];

      for (const tf of testFiles) {
        const testBase = this._baseName(tf.uri).toLowerCase();
        const baseMatch = testBase.includes(anchorBase.toLowerCase().replace(/\.[^.]+$/, ""));
        const symbolMatch =
          anchorSymbol.length > 0 &&
          tf.testNames.some((tn) => tn.toLowerCase().includes(anchorSymbol));

        if (baseMatch || symbolMatch) {
          matched.push(tf);
        }
      }

      if (matched.length === 0) continue;

      const evidenceRefs = matched.map((tf) => ({
        kind: "test" as const,
        ref: tf.uri,
        claim: `Test file ${this._baseName(tf.uri)} covers ${anchor.source.uri} (${anchor.source.symbol ?? "file-level"})`,
      }));

      links.push({
        anchorId: anchor.id,
        anchorFileUri: anchor.source.uri,
        anchorSymbol: anchor.source.symbol,
        matchedTests: matched,
        evidenceRefs,
      });
    }

    return links;
  }

  /**
   * Merges newly discovered test evidence refs into the anchor's existing
   * evidence array, avoiding duplicates by ref string.
   * Returns the merged array (does not mutate the anchor in place).
   */
  public mergeEvidence(
    anchor: KnowledgeAnchor,
    newRefs: Array<{ kind: "test"; ref: string; claim: string }>
  ): KnowledgeAnchor["content"]["evidence"] {
    const existing = new Set(anchor.content.evidence.map((e) => e.ref));
    const toAdd = newRefs.filter((r) => !existing.has(r.ref));
    return [...anchor.content.evidence, ...toAdd];
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private _baseName(uri: string): string {
    return uri.split(/[/\\]/).pop() ?? uri;
  }

  private _inferFramework(uri: string, content: string): DiscoveredTestFile["framework"] {
    if (uri.endsWith(".py")) {
      return content.includes("import pytest") ? "pytest" : "unittest";
    }
    if (content.includes("from vitest") || content.includes('import { describe') || content.includes("vitest")) {
      return "vitest";
    }
    if (content.includes("jest") || content.includes("@jest")) {
      return "jest";
    }
    return "unknown";
  }
}
