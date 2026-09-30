import type { FileAnalysisResult, ExtractedSymbol, ExtractedImport, ExtractedCall } from "./types.js";

export class ASTParser {
  /**
   * Parses code for TypeScript, JavaScript, or Python and extracts symbols, imports, and calls.
   */
  public parseFile(uri: string, content: string): FileAnalysisResult {
    const isPython = uri.endsWith(".py");
    const isTS = uri.endsWith(".ts") || uri.endsWith(".tsx");
    const isJS = uri.endsWith(".js") || uri.endsWith(".jsx");

    const language = isPython ? "python" : isTS ? "typescript" : isJS ? "javascript" : "unknown";

    if (isPython) {
      return this._parsePython(uri, content);
    }
    return this._parseTypeScript(uri, content, language);
  }

  private _parseTypeScript(
    uri: string,
    content: string,
    language: FileAnalysisResult["language"]
  ): FileAnalysisResult {
    const lines = content.split("\n");
    const symbols: ExtractedSymbol[] = [];
    const imports: ExtractedImport[] = [];
    const calls: ExtractedCall[] = [];

    let currentClass: string | undefined;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      // Skip comments and empty lines
      if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.length === 0) {
        continue;
      }

      // 1. Imports
      const importMatch = trimmed.match(/^import\s+(?:\{([^}]+)\}|\*\s+as\s+(\w+)|\w+)?\s+from\s+['"]([^'"]+)['"]/);
      if (importMatch) {
        const importedSymbols = importMatch[1]
          ? importMatch[1].split(",").map((s) => s.trim().split(" as ")[0].trim()).filter(Boolean)
          : importMatch[2]
          ? [importMatch[2]]
          : [];
        imports.push({
          source: importMatch[3],
          importedSymbols,
          line: i + 1,
        });
        continue;
      }

      // 2. Class declaration
      const classMatch = trimmed.match(/^(?:export\s+)?class\s+(\w+)/);
      if (classMatch) {
        currentClass = classMatch[1];
        symbols.push({
          name: currentClass,
          kind: "class",
          range: {
            start: { line: i, character: line.indexOf(currentClass) },
            end: { line: i, character: line.indexOf(currentClass) + currentClass.length },
          },
        });
        continue;
      }

      // 3. Interface declaration
      const interfaceMatch = trimmed.match(/^(?:export\s+)?interface\s+(\w+)/);
      if (interfaceMatch) {
        const ifaceName = interfaceMatch[1];
        symbols.push({
          name: ifaceName,
          kind: "interface",
          range: {
            start: { line: i, character: line.indexOf(ifaceName) },
            end: { line: i, character: line.indexOf(ifaceName) + ifaceName.length },
          },
        });
        continue;
      }

      // 4. Function declaration
      const funcMatch = trimmed.match(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/);
      if (funcMatch) {
        const funcName = funcMatch[1];
        symbols.push({
          name: funcName,
          kind: "function",
          range: {
            start: { line: i, character: line.indexOf(funcName) },
            end: { line: i, character: line.indexOf(funcName) + funcName.length },
          },
        });
        continue;
      }

      // 5. Method declaration inside class
      if (currentClass) {
        const methodMatch = trimmed.match(/^(?:public|private|protected|async)?\s*(\w+)\s*\([^)]*\)\s*(?::\s*[^{]+)?\s*\{/);
        if (methodMatch && !["if", "for", "while", "switch"].includes(methodMatch[1])) {
          const methodName = methodMatch[1];
          symbols.push({
            name: methodName,
            kind: "method",
            parentSymbol: currentClass,
            range: {
              start: { line: i, character: line.indexOf(methodName) },
              end: { line: i, character: line.indexOf(methodName) + methodName.length },
            },
          });
        }
      }

      // 6. Calls
      const callMatches = line.matchAll(/(\w+)\s*\(/g);
      for (const match of callMatches) {
        const callee = match[1];
        if (!["if", "for", "while", "switch", "catch", "function", "constructor"].includes(callee)) {
          calls.push({
            caller: currentClass,
            callee,
            line: i + 1,
          });
        }
      }
    }

    return {
      uri,
      language,
      symbols,
      imports,
      calls,
    };
  }

  private _parsePython(uri: string, content: string): FileAnalysisResult {
    const lines = content.split("\n");
    const symbols: ExtractedSymbol[] = [];
    const imports: ExtractedImport[] = [];
    const calls: ExtractedCall[] = [];

    let currentClass: string | undefined;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (trimmed.startsWith("#") || trimmed.length === 0) {
        continue;
      }

      // 1. Imports
      const fromImportMatch = trimmed.match(/^from\s+([\w.]+)\s+import\s+(.+)/);
      if (fromImportMatch) {
        const source = fromImportMatch[1];
        const importedSymbols = fromImportMatch[2].split(",").map((s) => s.trim().split(" as ")[0].trim());
        imports.push({
          source,
          importedSymbols,
          line: i + 1,
        });
        continue;
      }

      const importMatch = trimmed.match(/^import\s+([\w.]+)/);
      if (importMatch) {
        imports.push({
          source: importMatch[1],
          importedSymbols: [importMatch[1]],
          line: i + 1,
        });
        continue;
      }

      // 2. Class definition
      const classMatch = trimmed.match(/^class\s+(\w+)(?:\([^)]*\))?:/);
      if (classMatch) {
        currentClass = classMatch[1];
        symbols.push({
          name: currentClass,
          kind: "class",
          range: {
            start: { line: i, character: line.indexOf(currentClass) },
            end: { line: i, character: line.indexOf(currentClass) + currentClass.length },
          },
        });
        continue;
      }

      // 3. Function / Method definition
      const defMatch = trimmed.match(/^def\s+(\w+)\s*\([^)]*\)/);
      if (defMatch) {
        const defName = defMatch[1];
        const isIndented = line.startsWith("    ") || line.startsWith("\t");
        symbols.push({
          name: defName,
          kind: isIndented && currentClass ? "method" : "function",
          parentSymbol: isIndented ? currentClass : undefined,
          range: {
            start: { line: i, character: line.indexOf(defName) },
            end: { line: i, character: line.indexOf(defName) + defName.length },
          },
        });
        continue;
      }

      // 4. Calls
      const callMatches = line.matchAll(/(\w+)\s*\(/g);
      for (const match of callMatches) {
        const callee = match[1];
        if (!["if", "for", "while", "def", "class", "return", "print"].includes(callee)) {
          calls.push({
            caller: currentClass,
            callee,
            line: i + 1,
          });
        }
      }
    }

    return {
      uri,
      language: "python",
      symbols,
      imports,
      calls,
    };
  }
}
