import * as vscode from "vscode";
import type { GuidedSessionView } from "@codedrona/contracts";

/** Commands behind the marker's CodeLens; arguments are the session and step ids. */
export const BUILD_COMMANDS = {
  CHECK: "coachela.build.check",
  STUCK: "coachela.build.stuck",
  SHOW: "coachela.build.showStep",
} as const;

interface MarkedStep {
  sessionId: string;
  pieceId: string;
  file: string;
  line: number;
  goal: string;
}

/**
 * The *Write here* marker for the current Build step (07-guided-build-spec.md
 * §4.1): a decoration after the target line and a CodeLens with Check and
 * I'm stuck. It never edits the file; the learner's file only ever contains
 * what they typed.
 */
export class BuildMarker implements vscode.CodeLensProvider, vscode.Disposable {
  private step?: MarkedStep;
  private readonly changed = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this.changed.event;
  private readonly decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: "0 0 0 2px",
    borderStyle: "solid",
    borderColor: new vscode.ThemeColor("editorInfo.foreground"),
    after: {
      margin: "0 0 0 2em",
      color: new vscode.ThemeColor("editorCodeLens.foreground"),
      fontStyle: "italic",
    },
  });
  private readonly subscriptions: vscode.Disposable[];

  constructor() {
    this.subscriptions = [
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, this),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
    ];
  }

  /** Follows the session: marks the step while the learner writes, clears otherwise. */
  public update(view: GuidedSessionView | undefined): void {
    const step = view?.status === "active" ? view.build : undefined;
    this.step = step && step.phase === "writing" && step.line !== undefined
      ? { sessionId: view!.sessionId, pieceId: step.pieceId, file: step.file, line: step.line, goal: step.goal }
      : undefined;
    this.decorate();
    this.changed.fire();
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const step = this.step;
    if (!step || !this.matches(document.uri, step.file)) return [];
    const line = Math.min(step.line, Math.max(document.lineCount - 1, 0));
    const range = new vscode.Range(line, 0, line, 0);
    const args = [step.sessionId, step.pieceId];
    return [
      new vscode.CodeLens(range, { title: "✎ CoachELA: write this step here", command: BUILD_COMMANDS.SHOW, arguments: args }),
      new vscode.CodeLens(range, { title: "Check", command: BUILD_COMMANDS.CHECK, arguments: args }),
      new vscode.CodeLens(range, { title: "I'm stuck", command: BUILD_COMMANDS.STUCK, arguments: args }),
    ];
  }

  public dispose(): void {
    for (const s of this.subscriptions) s.dispose();
    this.decoration.dispose();
    this.changed.dispose();
  }

  private decorate(): void {
    const step = this.step;
    for (const editor of vscode.window.visibleTextEditors) {
      if (!step || !this.matches(editor.document.uri, step.file)) {
        editor.setDecorations(this.decoration, []);
        continue;
      }
      const line = Math.min(step.line, Math.max(editor.document.lineCount - 1, 0));
      const goal = step.goal.length > 80 ? `${step.goal.slice(0, 79)}…` : step.goal;
      editor.setDecorations(this.decoration, [{
        range: new vscode.Range(line, 0, line, 0),
        renderOptions: { after: { contentText: `✎ write here: ${goal}` } },
      }]);
    }
  }

  private matches(uri: vscode.Uri, relativePath: string): boolean {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return Boolean(folder) && uri.toString() === vscode.Uri.joinPath(folder!.uri, relativePath).toString();
  }
}
