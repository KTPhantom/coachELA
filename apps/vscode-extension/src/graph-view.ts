import * as vscode from "vscode";
import type { WebviewAction, HostNotification } from "@codedrona/contracts";
import { ASTParser, GraphBuilder, GraphProjectionService, type GraphFilter, type ProjectGraph } from "@codedrona/ast-engine";

/**
 * GraphViewProvider renders the Living Architecture Map as a VS Code sidebar
 * webview. It owns a GraphProjectionService and rebuilds the in-memory graph
 * on demand from the workspace files it can read.
 *
 * Design decisions:
 * - Pure SVG force-directed layout in the webview JS — no external libraries,
 *   no CDN requests, strict CSP compliance.
 * - Sends graph.snapshot on load and on every filter change from the UI.
 * - Clicking a node fires graph.nodeClick back to the extension host which
 *   navigates the editor to the source range.
 */
export class GraphViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "coachela.graphView";
  private _view?: vscode.WebviewView;
  private readonly _projection = new GraphProjectionService();
  private readonly _parser = new ASTParser();
  private _graph: ProjectGraph = { nodes: [], edges: [] };
  private readonly _builder = new GraphBuilder();

  constructor(private readonly _extensionUri: vscode.Uri) {}

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _ctx: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };
    webviewView.webview.html = this._getHtml();
    webviewView.webview.onDidReceiveMessage(async (action: WebviewAction) => {
      await this._handleAction(action);
    });
    // Push an initial snapshot when the view opens
    void this._sendSnapshot();
  }

  /** The full graph from the last build; empty until the map is opened or refreshed. */
  public getGraph(): ProjectGraph {
    return this._graph;
  }

  /** Called externally (e.g. coach.refreshGraph command) to rebuild and push. */
  public async refresh(): Promise<void> {
    await this._sendSnapshot();
  }

  // ── Private ──────────────────────────────────────────────────────────────

  private async _handleAction(action: WebviewAction): Promise<void> {
    switch (action.type) {
      case "graph.request": {
        const filter: GraphFilter | undefined = action.payload
          ? {
              kind: action.payload.filterKind as GraphFilter["kind"] | undefined,
              file: action.payload.filterFile,
              depth: action.payload.depth,
            }
          : undefined;
        await this._sendSnapshot(filter);
        break;
      }
      case "graph.nodeClick": {
        this._navigateToNode(action.payload.nodeId);
        break;
      }
    }
  }

  private async _sendSnapshot(filter?: GraphFilter): Promise<void> {
    // Build graph from open workspace files
    const analyses: ReturnType<ASTParser["parseFile"]>[] = [];
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders) {
      const uris = await vscode.workspace.findFiles(
        "**/*.{ts,tsx,js,py}",
        "**/node_modules/**",
        200
      );
      for (const uri of uris) {
        try {
          const bytes = await vscode.workspace.fs.readFile(uri);
          const content = new TextDecoder().decode(bytes);
          analyses.push(this._parser.parseFile(uri.fsPath, content));
        } catch {
          // Skip unreadable files silently
        }
      }
    }

    this._graph = this._builder.buildGraph(analyses);
    const snapshot = this._projection.project(this._graph.nodes, this._graph.edges, filter);

    const notification: HostNotification = {
      type: "graph.snapshot",
      payload: {
        nodes: snapshot.nodes.map((n) => ({
          id: n.id,
          kind: n.kind,
          label: n.label,
          uri: n.uri,
          metadata: n.metadata,
        })),
        edges: snapshot.edges.map((e) => ({
          from: e.from,
          to: e.to,
          kind: e.kind,
          evidence: e.evidence,
        })),
        totalNodes: snapshot.totalNodes,
        totalEdges: snapshot.totalEdges,
        appliedFilter: filter
          ? {
              kind: filter.kind,
              file: filter.file,
              depth: filter.depth,
            }
          : undefined,
      },
    };
    this._post(notification);
  }

  private _navigateToNode(nodeId: string): void {
    // nodeId format: "file:<uri>" or "symbol:<uri>#<name>"
    const fileMatch = nodeId.match(/^(?:file|symbol):(.+?)(?:#.*)?$/);
    if (!fileMatch) return;
    const uriStr = fileMatch[1];
    try {
      const uri = vscode.Uri.file(uriStr);
      vscode.window.showTextDocument(uri, { preview: true }).then(undefined, () => {
        // If the file can't be opened, show an informational notice
        vscode.window.showInformationMessage(`CoachELA: Cannot open ${uriStr}`);
      });
    } catch {
      // ignore
    }
  }

  private _post(notification: HostNotification): void {
    this._view?.webview.postMessage(notification);
  }

  private _getHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CoachELA — Living Architecture Map</title>
  <style>
    :root {
      --bg: var(--vscode-sideBar-background, #1e1e1e);
      --fg: var(--vscode-sideBar-foreground, #cccccc);
      --card: var(--vscode-editor-background, #252526);
      --border: var(--vscode-widget-border, #3c3c3c);
      --btn-bg: var(--vscode-button-background, #0e639c);
      --btn-fg: var(--vscode-button-foreground, #ffffff);
      --btn-hover: var(--vscode-button-hoverBackground, #1177bb);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family, -apple-system, "Segoe UI", sans-serif);
      font-size: 12px;
      color: var(--fg);
      background: var(--bg);
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }
    /* ── Accessibility: reduced-motion & focus management ──────────────────── */
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; }
    }
    :focus-visible { outline: 2px solid var(--btn-bg, #0e639c); outline-offset: 2px; }
    :focus:not(:focus-visible) { outline: none; }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0;
      margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
    button:disabled, [aria-disabled="true"] { cursor: not-allowed; opacity: .6; }
    .toolbar {
      display: flex;
      gap: 6px;
      padding: 8px;
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
      flex-wrap: wrap;
      align-items: center;
    }
    .toolbar select, .toolbar input {
      background: var(--card);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 3px 6px;
      font-size: 11px;
    }
    .btn {
      background: var(--btn-bg); color: var(--btn-fg);
      border: none; border-radius: 3px; padding: 4px 10px;
      cursor: pointer; font-size: 11px;
    }
    .btn:hover { background: var(--btn-hover); }
    #canvas { flex: 1; width: 100%; display: block; }
    .stats {
      padding: 4px 8px;
      font-size: 10px;
      opacity: .7;
      border-top: 1px solid var(--border);
      flex-shrink: 0;
    }
    .tooltip {
      position: fixed;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 6px 8px;
      font-size: 11px;
      pointer-events: none;
      display: none;
      max-width: 240px;
      word-break: break-all;
      z-index: 999;
    }
  </style>
</head>
<body>
  <div class="toolbar" role="toolbar" aria-label="Graph filter controls">
    <label for="kindFilter" class="sr-only">Filter by node kind</label>
    <select id="kindFilter" aria-label="Node kind filter">
      <option value="">All kinds</option>
      <option value="file">Files</option>
      <option value="symbol">Symbols</option>
      <option value="package">Packages</option>
      <option value="test">Tests</option>
      <option value="api">APIs</option>
    </select>
    <label for="fileFilter" class="sr-only">Filter by file name</label>
    <input id="fileFilter" type="text" placeholder="Filter by file…"
      aria-label="File name filter" style="flex:1; min-width:80px;">
    <label for="depthFilter" class="sr-only">Depth limit</label>
    <select id="depthFilter" aria-label="Graph depth limit">
      <option value="">No depth limit</option>
      <option value="1">Depth 1</option>
      <option value="2">Depth 2</option>
      <option value="3">Depth 3</option>
    </select>
    <button class="btn" id="applyBtn" aria-label="Apply graph filters">Apply</button>
    <button class="btn" id="refreshBtn"
      style="background:transparent;border:1px solid var(--border);color:var(--fg);"
      aria-label="Refresh architecture map">↺</button>
  </div>
  <svg id="canvas" role="img" aria-label="Living architecture map — interactive force-directed graph"></svg>
  <div class="stats" id="stats" aria-live="polite">Loading graph…</div>
  <div class="tooltip" id="tooltip" role="tooltip" aria-hidden="true"></div>

  <script>
    const vscode = acquireVsCodeApi();

    // ── Simple force-directed layout ────────────────────────────────────────
    // Nodes: { id, x, y, vx, vy, kind, label, uri }
    // Edges: { from, to, kind }

    let nodes = [], edges = [], simInterval = null;
    const svg = document.getElementById('canvas');
    const stats = document.getElementById('stats');
    const tooltip = document.getElementById('tooltip');

    const KIND_COLOR = {
      file:    '#4fc3f7',
      symbol:  '#81c784',
      package: '#ffb74d',
      test:    '#f06292',
      api:     '#ce93d8',
      database:'#80cbc4',
    };
    const DEFAULT_COLOR = '#9e9e9e';

    function nodeColor(kind) { return KIND_COLOR[kind] ?? DEFAULT_COLOR; }
    function nodeRadius(kind) { return kind === 'file' ? 8 : 6; }

    function initPositions(ns, w, h) {
      const cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.35;
      ns.forEach((n, i) => {
        const angle = (2 * Math.PI * i) / ns.length;
        n.x = cx + r * Math.cos(angle);
        n.y = cy + r * Math.sin(angle);
        n.vx = 0; n.vy = 0;
      });
    }

    function runForce(ns, es, iterations) {
      const nodeMap = new Map(ns.map(n => [n.id, n]));
      const REPEL = 800, ATTRACT = 0.03, DAMP = 0.85, CENTER = 0.005;
      const w = svg.clientWidth || 300, h = svg.clientHeight || 400;
      const cx = w / 2, cy = h / 2;

      for (let iter = 0; iter < iterations; iter++) {
        // Repulsion
        for (let i = 0; i < ns.length; i++) {
          for (let j = i + 1; j < ns.length; j++) {
            const a = ns[i], b = ns[j];
            const dx = a.x - b.x, dy = a.y - b.y;
            const dist = Math.sqrt(dx * dx + dy * dy) || 1;
            const force = REPEL / (dist * dist);
            a.vx += force * dx / dist; a.vy += force * dy / dist;
            b.vx -= force * dx / dist; b.vy -= force * dy / dist;
          }
        }
        // Attraction along edges
        for (const e of es) {
          const a = nodeMap.get(e.from), b = nodeMap.get(e.to);
          if (!a || !b) continue;
          const dx = b.x - a.x, dy = b.y - a.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const targetDist = 90;
          const force = ATTRACT * (dist - targetDist);
          a.vx += force * dx / dist; a.vy += force * dy / dist;
          b.vx -= force * dx / dist; b.vy -= force * dy / dist;
        }
        // Centering
        for (const n of ns) {
          n.vx += (cx - n.x) * CENTER;
          n.vy += (cy - n.y) * CENTER;
          n.vx *= DAMP; n.vy *= DAMP;
          n.x += n.vx; n.y += n.vy;
          n.x = Math.max(12, Math.min(w - 12, n.x));
          n.y = Math.max(12, Math.min(h - 12, n.y));
        }
      }
    }

    function svgNS(tag, attrs = {}) {
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    }

    function render(ns, es) {
      svg.innerHTML = '';
      const nodeMap = new Map(ns.map(n => [n.id, n]));

      // Defs: arrowhead marker
      const defs = svgNS('defs');
      const marker = svgNS('marker', { id:'arrow', markerWidth:'6', markerHeight:'6',
        refX:'5', refY:'3', orient:'auto' });
      const path = svgNS('path', { d:'M0,0 L0,6 L6,3 z', fill:'#555' });
      marker.appendChild(path); defs.appendChild(marker);
      svg.appendChild(defs);

      // Edges
      const edgeG = svgNS('g');
      for (const e of es) {
        const a = nodeMap.get(e.from), b = nodeMap.get(e.to);
        if (!a || !b) continue;
        const line = svgNS('line', {
          x1: a.x, y1: a.y, x2: b.x, y2: b.y,
          stroke: '#444', 'stroke-width': '1',
          'marker-end': 'url(#arrow)'
        });
        edgeG.appendChild(line);
      }
      svg.appendChild(edgeG);

      // Nodes
      const nodeG = svgNS('g');
      for (const n of ns) {
        const g = svgNS('g', { 'data-id': n.id, style: 'cursor:pointer' });
        const r = nodeRadius(n.kind);
        const circle = svgNS('circle', {
          cx: n.x, cy: n.y, r,
          fill: nodeColor(n.kind),
          stroke: '#1e1e1e', 'stroke-width': '1.5',
        });
        // Truncated label
        const maxLen = 14;
        const shortLabel = n.label.length > maxLen ? n.label.slice(-maxLen) : n.label;
        const text = svgNS('text', {
          x: n.x, y: n.y + r + 10,
          'text-anchor': 'middle',
          fill: '#ccc',
          'font-size': '9',
          'pointer-events': 'none',
        });
        text.textContent = shortLabel;

        g.appendChild(circle);
        g.appendChild(text);
        g.addEventListener('click', () => {
          vscode.postMessage({ type: 'graph.nodeClick', payload: { nodeId: n.id } });
        });
        g.addEventListener('mousemove', (ev) => {
          tooltip.style.display = 'block';
          tooltip.style.left = (ev.clientX + 10) + 'px';
          tooltip.style.top  = (ev.clientY + 10) + 'px';
          tooltip.textContent = n.label + ' (' + n.kind + ')' + (n.uri ? '\\n' + n.uri : '');
        });
        g.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
        nodeG.appendChild(g);
      }
      svg.appendChild(nodeG);
    }

    function loadGraph(graphNodes, graphEdges) {
      if (simInterval) clearInterval(simInterval);

      const w = svg.clientWidth || 300, h = svg.clientHeight || 400;
      nodes = graphNodes.map(n => ({ ...n, vx: 0, vy: 0 }));
      edges = graphEdges;

      if (nodes.length === 0) {
        svg.innerHTML = '<text x="50%" y="50%" text-anchor="middle" fill="#666" font-size="12">No nodes to display.</text>';
        return;
      }

      initPositions(nodes, w, h);
      // Run 60 warm-up iterations then settle
      runForce(nodes, edges, 60);
      render(nodes, edges);

      let ticks = 0;
      simInterval = setInterval(() => {
        runForce(nodes, edges, 5);
        render(nodes, edges);
        if (++ticks > 60) clearInterval(simInterval);
      }, 32);
    }

    // ── Controls ─────────────────────────────────────────────────────────────
    document.getElementById('applyBtn').addEventListener('click', () => {
      const filterKind  = document.getElementById('kindFilter').value || undefined;
      const filterFile  = document.getElementById('fileFilter').value.trim() || undefined;
      const depthStr    = document.getElementById('depthFilter').value;
      const depth       = depthStr ? parseInt(depthStr, 10) : undefined;
      vscode.postMessage({ type: 'graph.request', payload: { filterKind, filterFile, depth } });
    });

    document.getElementById('refreshBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'graph.request' });
    });

    // ── Message handler ───────────────────────────────────────────────────────
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'graph.snapshot') {
        const { nodes: ns, edges: es, totalNodes, totalEdges } = msg.payload;
        stats.textContent = totalNodes + ' nodes · ' + totalEdges + ' edges'
          + (msg.payload.appliedFilter ? ' · filtered' : '');
        loadGraph(ns, es);
      }
    });
  </script>
</body>
</html>`;
  }
}
