import type { Range } from "@codedrona/contracts";

export type SymbolKind = "class" | "method" | "function" | "variable" | "interface";

export interface ExtractedSymbol {
  name: string;
  kind: SymbolKind;
  range: Range;
  parentSymbol?: string;
  signature?: string;
}

export interface ExtractedImport {
  source: string;
  importedSymbols: string[];
  line: number;
}

export interface ExtractedCall {
  caller?: string;
  callee: string;
  line: number;
}

export interface FileAnalysisResult {
  uri: string;
  language: "typescript" | "javascript" | "python" | "unknown";
  symbols: ExtractedSymbol[];
  imports: ExtractedImport[];
  calls: ExtractedCall[];
}
