import * as vscode from "vscode";
import type { AnchorManager } from "@codedrona/knowledge-engine";
import type { KnowledgeAnchor } from "@codedrona/contracts";

export class AnchorTreeItem extends vscode.TreeItem {
  constructor(
    public readonly anchor: KnowledgeAnchor,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None
  ) {
    super(anchor.content.whyStack.what, collapsibleState);

    this.tooltip = `${anchor.source.uri} [${anchor.source.start.line + 1}:${anchor.source.start.character + 1}]`;
    this.description = `${anchor.source.uri} (${anchor.status})`;

    // Icon depending on status
    if (anchor.status === "active") {
      this.iconPath = new vscode.ThemeIcon("check", new vscode.ThemeColor("charts.green"));
    } else if (anchor.status === "needs-review") {
      this.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("charts.yellow"));
    } else {
      this.iconPath = new vscode.ThemeIcon("circle-slash", new vscode.ThemeColor("charts.red"));
    }

    // Command to open file at position
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (workspaceFolder) {
      const fileUri = vscode.Uri.joinPath(workspaceFolder.uri, anchor.source.uri);
      this.command = {
        command: "vscode.open",
        title: "Open Anchored Code",
        arguments: [
          fileUri,
          {
            selection: new vscode.Range(
              new vscode.Position(anchor.source.start.line, anchor.source.start.character),
              new vscode.Position(anchor.source.end.line, anchor.source.end.character)
            ),
          },
        ],
      };
    }
  }
}

export class AnchorExplorerProvider implements vscode.TreeDataProvider<AnchorTreeItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<AnchorTreeItem | undefined | null | void> =
    new vscode.EventEmitter<AnchorTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData: vscode.Event<AnchorTreeItem | undefined | null | void> =
    this._onDidChangeTreeData.event;

  constructor(private readonly anchorManager: AnchorManager) {}

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: AnchorTreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(_element?: AnchorTreeItem): Thenable<AnchorTreeItem[]> {
    const anchors = this.anchorManager.listAnchors();
    const items = anchors.map((a) => new AnchorTreeItem(a));
    return Promise.resolve(items);
  }
}
