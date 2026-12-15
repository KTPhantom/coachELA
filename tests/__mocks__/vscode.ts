/**
 * Minimal vscode stub for Vitest unit tests.
 *
 * Only the values actually used by the modules under test need to be present.
 * Anything calling real VS Code APIs (workspace.fs, window.showX, etc.) is not
 * exercised in unit tests — those paths live inside extension lifecycle methods.
 */

export const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
} as const;

export const window = {
  showInformationMessage: () => Promise.resolve(undefined),
  showWarningMessage: () => Promise.resolve(undefined),
  showErrorMessage: () => Promise.resolve(undefined),
  createTextEditorDecorationType: () => ({ dispose: () => {} }),
  activeTextEditor: undefined,
  onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
  createOutputChannel: () => ({
    appendLine: () => {},
    clear: () => {},
    show: () => {},
    dispose: () => {},
  }),
};

export const workspace = {
  workspaceFolders: undefined,
  fs: { readFile: async () => new Uint8Array() },
  findFiles: async () => [],
  openTextDocument: async () => ({ getText: () => "", save: async () => {} }),
  applyEdit: async () => true,
  onDidChangeTextDocument: () => ({ dispose: () => {} }),
};

export const languages = {
  getDiagnostics: () => [],
  onDidChangeDiagnostics: () => ({ dispose: () => {} }),
};

export const commands = {
  registerCommand: () => ({ dispose: () => {} }),
  executeCommand: async () => undefined,
};

export const Uri = {
  file: (path: string) => ({ fsPath: path, toString: () => path }),
  parse: (str: string) => ({ fsPath: str, toString: () => str }),
  joinPath: (base: { fsPath: string }, ...parts: string[]) => {
    const joined = [base.fsPath, ...parts].join("/");
    return { fsPath: joined, toString: () => joined };
  },
};

export class Range {
  constructor(
    public start: { line: number; character: number },
    public end: { line: number; character: number }
  ) {}
}

export class Position {
  constructor(public line: number, public character: number) {}
}

export class WorkspaceEdit {
  replace() {}
  insert() {}
  createFile() {}
  deleteFile() {}
}

export const EventEmitter = class {
  event = () => ({ dispose: () => {} });
  fire() {}
  dispose() {}
};

export class TreeItem {
  constructor(public label: string) {}
}

export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };

export class ThemeIcon {
  constructor(public id: string) {}
}

// ── Language Model API (vscode.lm), for VSCodeLanguageModelProvider tests ────
export class LanguageModelError extends Error {
  constructor(message: string, public readonly code = "Unknown") {
    super(message);
  }
}

export const LanguageModelChatMessage = {
  User: (content: string) => ({ role: "user", content }),
};

/** Tests put fake models in `lm.models`. */
export const lm = {
  models: [] as Array<{ vendor: string; family: string }>,
  selectChatModels: async (selector?: { family?: string }) =>
    lm.models.filter((m) => !selector?.family || m.family === selector.family),
};
