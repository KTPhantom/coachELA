import * as vscode from "vscode";
import * as path from "node:path";

export interface AppliedChangeRecord {
  changeId: string;
  taskId: string;
  blockId: string;
  timestamp: string;
  fileUri: string;
  previousContent: string;
  appliedContent: string;
  summary: string;
}

export class DiffManager {
  private undoStack: AppliedChangeRecord[] = [];

  /**
   * Applies the proposed file modification cleanly via VS Code WorkspaceEdit
   * and records the change in the undo stack.
   */
  public async applyBlockChange(params: {
    taskId: string;
    blockId: string;
    fileRelativePath: string;
    newContent: string;
    summary: string;
  }): Promise<AppliedChangeRecord> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      throw new Error("No open workspace folder to apply changes to.");
    }

    const normalizedPath = params.fileRelativePath.replace(/\\/g, "/");
    const targetPath = path.resolve(workspaceFolder.uri.fsPath, normalizedPath);
    const relativeTarget = path.relative(workspaceFolder.uri.fsPath, targetPath);
    if (!relativeTarget || relativeTarget === "." || relativeTarget.startsWith(`..${path.sep}`) || path.isAbsolute(relativeTarget)) {
      throw new Error(`Refusing to apply a change outside the workspace: ${params.fileRelativePath}`);
    }
    const fileUri = vscode.Uri.file(targetPath);
    let previousContent = "";

    try {
      const existingData = await vscode.workspace.fs.readFile(fileUri);
      previousContent = new TextDecoder("utf-8").decode(existingData);
    } catch {
      // File may be newly created
      previousContent = "";
    }

    const edit = new vscode.WorkspaceEdit();
    const doc = await vscode.workspace.openTextDocument(fileUri).then(
      (d) => d,
      () => null
    );

    if (doc) {
      const fullRange = new vscode.Range(
        doc.positionAt(0),
        doc.positionAt(doc.getText().length)
      );
      edit.replace(fileUri, fullRange, params.newContent);
    } else {
      edit.createFile(fileUri, { overwrite: true });
      edit.insert(fileUri, new vscode.Position(0, 0), params.newContent);
    }

    const success = await vscode.workspace.applyEdit(edit);
    if (!success) {
      throw new Error(`Failed to apply workspace edit for ${params.fileRelativePath}`);
    }

    // Save document after applying edit
    const openedDoc = await vscode.workspace.openTextDocument(fileUri);
    await openedDoc.save();

    const changeRecord: AppliedChangeRecord = {
      changeId: `change-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      taskId: params.taskId,
      blockId: params.blockId,
      timestamp: new Date().toISOString(),
      fileUri: fileUri.toString(),
      previousContent,
      appliedContent: params.newContent,
      summary: params.summary,
    };

    this.undoStack.push(changeRecord);
    return changeRecord;
  }

  /**
   * Reverts a specific applied change or the most recent change.
   */
  public async revertChange(changeId?: string): Promise<AppliedChangeRecord | undefined> {
    if (this.undoStack.length === 0) {
      return undefined;
    }

    let recordIndex = -1;
    if (changeId) {
      recordIndex = this.undoStack.findIndex((r) => r.changeId === changeId);
    } else {
      recordIndex = this.undoStack.length - 1;
    }

    if (recordIndex === -1) {
      return undefined;
    }

    const record = this.undoStack[recordIndex];
    const targetUri = vscode.Uri.parse(record.fileUri);

    const edit = new vscode.WorkspaceEdit();
    if (record.previousContent === "") {
      // If the file was brand new, delete it
      edit.deleteFile(targetUri, { ignoreIfNotExists: true });
    } else {
      const doc = await vscode.workspace.openTextDocument(targetUri);
      const fullRange = new vscode.Range(
        doc.positionAt(0),
        doc.positionAt(doc.getText().length)
      );
      edit.replace(targetUri, fullRange, record.previousContent);
    }

    const success = await vscode.workspace.applyEdit(edit);
    if (!success) {
      throw new Error(`Failed to revert change ${record.changeId}`);
    }

    const doc = await vscode.workspace.openTextDocument(targetUri).then(
      (d) => d,
      () => null
    );
    if (doc) {
      await doc.save();
    }

    this.undoStack.splice(recordIndex, 1);
    return record;
  }

  public getUndoStack(): readonly AppliedChangeRecord[] {
    return this.undoStack;
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }
}
