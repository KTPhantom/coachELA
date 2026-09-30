import * as vscode from "vscode";

export interface WorkspaceContextSnapshot {
  workspaceName?: string;
  workspaceRoot?: string;
  activeFilePath?: string;
  activeLanguageId?: string;
  selectionText?: string;
  selectionRange?: { startLine: number; startChar: number; endLine: number; endChar: number };
  openFiles: string[];
}

export class WorkspaceContextReader {
  public static getSnapshot(): WorkspaceContextSnapshot {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const activeEditor = vscode.window.activeTextEditor;

    let activeFilePath: string | undefined;
    let activeLanguageId: string | undefined;
    let selectionText: string | undefined;
    let selectionRange: WorkspaceContextSnapshot["selectionRange"];

    if (activeEditor) {
      activeFilePath = vscode.workspace.asRelativePath(activeEditor.document.uri);
      activeLanguageId = activeEditor.document.languageId;
      if (!activeEditor.selection.isEmpty) {
        selectionText = activeEditor.document.getText(activeEditor.selection);
        selectionRange = {
          startLine: activeEditor.selection.start.line,
          startChar: activeEditor.selection.start.character,
          endLine: activeEditor.selection.end.line,
          endChar: activeEditor.selection.end.character,
        };
      }
    }

    const openFiles = vscode.workspace.textDocuments
      .filter((doc) => !doc.isUntitled && doc.uri.scheme === "file")
      .map((doc) => vscode.workspace.asRelativePath(doc.uri));

    return {
      workspaceName: workspaceFolder?.name,
      workspaceRoot: workspaceFolder?.uri.fsPath,
      activeFilePath,
      activeLanguageId,
      selectionText,
      selectionRange,
      openFiles: Array.from(new Set(openFiles)),
    };
  }

  public static async readFileContent(relativePath: string): Promise<string | undefined> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return undefined;

    const uri = vscode.Uri.joinPath(workspaceFolder.uri, relativePath);
    try {
      const data = await vscode.workspace.fs.readFile(uri);
      return new TextDecoder("utf-8").decode(data);
    } catch {
      return undefined;
    }
  }
}
