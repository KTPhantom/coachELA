import type { SessionSnapshot } from "@codedrona/agent-runtime";

/** The slice of `vscode.Memento` the store needs; `context.workspaceState` satisfies it. */
export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface SavedSessionInfo {
  sessionId: string;
  goal: string;
  savedAt: string;
  status: string;
  applied: number;
  total: number;
}

/** Oldest saved sessions beyond this are dropped. */
export const MAX_SAVED_SESSIONS = 5;

/**
 * Saved guided sessions (06-guided-reveal-spec.md §13 P1).
 *
 * Backed by `context.workspaceState`: local to this machine and workspace,
 * never synced, and never a file in the workspace. Snapshots include hidden
 * staged code, so nothing here is shown or logged; `list` returns only what
 * a picker needs.
 */
export class GuidedSessionStore {
  public static readonly KEY = "coachela.guidedSessions";

  constructor(private readonly memento: MementoLike) {}

  public list(): SavedSessionInfo[] {
    return Object.values(this.all())
      .map(({ savedAt, session }) => ({
        sessionId: session.sessionId,
        goal: session.goal,
        savedAt,
        status: session.status,
        applied: session.pieces.filter((p) => p.state === "applied").length,
        total: session.pieces.length,
      }))
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  public load(sessionId: string): SessionSnapshot | undefined {
    return this.all()[sessionId];
  }

  /** Saves a snapshot, or deletes the entry when there is none (the session finished). */
  public async save(sessionId: string, snapshot: SessionSnapshot | undefined): Promise<void> {
    const all = this.all();
    if (snapshot) all[sessionId] = snapshot;
    else if (sessionId in all) delete all[sessionId];
    else return;
    const kept = Object.values(all)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
      .slice(0, MAX_SAVED_SESSIONS);
    await this.memento.update(GuidedSessionStore.KEY, Object.fromEntries(kept.map((s) => [s.session.sessionId, s])));
  }

  public async delete(sessionId: string): Promise<void> {
    await this.save(sessionId, undefined);
  }

  public async clear(): Promise<void> {
    await this.memento.update(GuidedSessionStore.KEY, undefined);
  }

  private all(): Record<string, SessionSnapshot> {
    const stored = this.memento.get<Record<string, SessionSnapshot>>(GuidedSessionStore.KEY);
    return stored && typeof stored === "object" ? { ...stored } : {};
  }
}
