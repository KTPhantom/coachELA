import * as vscode from "vscode";
import type { WorkspaceContext } from "@codedrona/agent-runtime";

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
  private static readonly MAX_CONTEXT_FILES = 300;
  private static readonly MAX_FILE_BYTES = 64 * 1024;
  private static readonly MAX_TOTAL_BYTES = 1_500_000;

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

  /** Read a bounded text-only workspace snapshot for an agent task. */
  public static async readAgentContext(): Promise<WorkspaceContext> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      throw new Error("Open a workspace folder before starting a CodeDrona task.");
    }

    const files = new Map<string, string>();
    const uris = await vscode.workspace.findFiles(
      "**/*",
      "**/{node_modules,.git,dist,out,coverage,.next}/**",
      this.MAX_CONTEXT_FILES
    );
    let totalBytes = 0;

    for (const uri of uris) {
      try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        if (bytes.length === 0 || bytes.length > this.MAX_FILE_BYTES || totalBytes + bytes.length > this.MAX_TOTAL_BYTES) {
          continue;
        }
        const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (content.includes("\u0000")) continue;
        const relativePath = vscode.workspace.asRelativePath(uri).replace(/\\/g, "/");
        files.set(relativePath, content);
        totalBytes += bytes.length;
      } catch {
        // Ignore unreadable or non-UTF-8 files rather than failing the task snapshot.
      }
    }

    const snapshot = this.getSnapshot();
    if (snapshot.activeFilePath && !files.has(snapshot.activeFilePath)) {
      const activeContent = await this.readFileContent(snapshot.activeFilePath);
      if (activeContent !== undefined && Buffer.byteLength(activeContent, "utf8") <= this.MAX_FILE_BYTES) {
        files.set(snapshot.activeFilePath.replace(/\\/g, "/"), activeContent);
      }
    }

    return {
      workspaceId: workspaceFolder.uri.toString(),
      files,
    };
  }
}
