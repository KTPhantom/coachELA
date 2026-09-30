import * as vscode from "vscode";
import type { AnchorManager } from "@codedrona/knowledge-engine";
import type { KnowledgeAnchor } from "@codedrona/contracts";

export class DecorationManager {
  private decorationType: vscode.TextEditorDecorationType;

  constructor(private readonly anchorManager: AnchorManager) {
    this.decorationType = vscode.window.createTextEditorDecorationType({
      after: {
        contentText: " ⚓ [CodeDrona Anchor]",
        color: new vscode.ThemeColor("editorCodeLens.foreground"),
        margin: "0 0 0 16px",
        fontStyle: "italic",
      },
      isWholeLine: false,
      overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.infoForeground"),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });
  }

  public updateDecorations(editor?: vscode.TextEditor): void {
    if (!editor) return;

    const relativePath = vscode.workspace.asRelativePath(editor.document.uri);
    const anchors = this.anchorManager.findByFile(relativePath);

    if (anchors.length === 0) {
      editor.setDecorations(this.decorationType, []);
      return;
    }

    const decorationOptions: vscode.DecorationOptions[] = anchors.map((anchor) => {
      const startLine = Math.min(anchor.source.start.line, editor.document.lineCount - 1);
      const endLine = Math.min(anchor.source.end.line, editor.document.lineCount - 1);

      const range = new vscode.Range(
        new vscode.Position(startLine, anchor.source.start.character),
        new vscode.Position(endLine, anchor.source.end.character)
      );

      const hoverMessage = this._createHoverMessage(anchor);

      return {
        range,
        hoverMessage,
      };
    });

    editor.setDecorations(this.decorationType, decorationOptions);
  }

  private _createHoverMessage(anchor: KnowledgeAnchor): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.supportHtml = true;

    const why = anchor.content.whyStack;
    md.appendMarkdown(`### ⚓ CodeDrona Knowledge Anchor\n\n`);
    md.appendMarkdown(`**Status:** \`${anchor.status}\` | **Block:** \`${anchor.blockId}\`\n\n`);
    md.appendMarkdown(`---\n\n`);
    md.appendMarkdown(`**What:** ${why.what}\n\n`);
    md.appendMarkdown(`**Why:** ${why.why}\n\n`);
    md.appendMarkdown(`**Why Here:** ${why.whyHere}\n\n`);
    md.appendMarkdown(`**Why Not (Alternative):** ${why.whyNot}\n\n`);
    md.appendMarkdown(`**What Breaks:** ${why.whatBreaks}\n\n`);

    if (anchor.content.concepts.length > 0) {
      const conceptsList = anchor.content.concepts.map((c) => `\`${c.name}\``).join(", ");
      md.appendMarkdown(`**Concepts:** ${conceptsList}\n\n`);
    }

    if (anchor.content.verification.length > 0) {
      md.appendMarkdown(`**Verification:** ${anchor.content.verification[0].instruction}\n`);
    }

    return md;
  }

  public dispose(): void {
    this.decorationType.dispose();
  }
}
