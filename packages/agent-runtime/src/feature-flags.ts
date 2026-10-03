/**
 * FeatureFlags — lightweight runtime feature-flag registry.
 *
 * Flags control experimental agent paths, optional UX features, and telemetry
 * opt-in.  In M6 they are stored in memory and can be seeded from a JSON
 * settings blob (e.g., VS Code workspace settings or an env variable).
 *
 * Design: all reads are pure boolean; no async, no I/O.
 * The extension host owns the lifecycle — it creates one FeatureFlags instance
 * and passes it to services that need flag checks.
 */

export type FlagName =
  | "experimentalAgents"      // Enable M5 OrchestratorEngine pipeline (vs. M1 planner)
  | "sandboxMode"             // Allow SandboxManager to spawn child processes
  | "telemetryOptIn"          // Send aggregate product events to telemetry API
  | "multiProviderGateway"    // Enable provider selection UI in Coach panel
  | "graphViewBeta"           // Enable the living architecture map sidebar panel
  | "debugWorkflow"           // Enable DebugWorkflowService diagnostic watcher
  | "learningDashboard"       // Enable Learning Progress sidebar panel
  | "promptInjectionDefense"; // Scan file content for injection before model calls

/** Default flag values shipped with the extension. */
const DEFAULTS: Record<FlagName, boolean> = {
  experimentalAgents:      false,  // opt-in only; requires a configured provider
  sandboxMode:             true,
  telemetryOptIn:          false,  // explicit consent required
  multiProviderGateway:    false,
  graphViewBeta:           true,
  debugWorkflow:           true,
  learningDashboard:       true,
  promptInjectionDefense:  true,
};

export class FeatureFlags {
  private readonly _flags: Map<FlagName, boolean>;

  /**
   * @param overrides  Optional partial settings blob — keys not present use defaults.
   *                   Pass `vscode.workspace.getConfiguration("codedrona")` converted
   *                   to a plain object, or a JSON-parsed env variable.
   */
  constructor(overrides: Partial<Record<FlagName, boolean>> = {}) {
    this._flags = new Map(
      (Object.entries(DEFAULTS) as [FlagName, boolean][]).map(([k, v]) => [
        k,
        k in overrides ? (overrides[k] as boolean) : v,
      ])
    );
  }

  /** Returns the current value of a flag. */
  public isEnabled(flag: FlagName): boolean {
    return this._flags.get(flag) ?? false;
  }

  /** Programmatically override a flag at runtime (e.g., from settings change). */
  public set(flag: FlagName, value: boolean): void {
    this._flags.set(flag, value);
  }

  /** Returns a plain-object snapshot of all current flag values. */
  public snapshot(): Record<FlagName, boolean> {
    return Object.fromEntries(this._flags) as Record<FlagName, boolean>;
  }

  /** Returns all flags that differ from their default values. */
  public overrides(): Partial<Record<FlagName, boolean>> {
    const result: Partial<Record<FlagName, boolean>> = {};
    for (const [k, v] of this._flags.entries()) {
      if (DEFAULTS[k] !== v) result[k] = v;
    }
    return result;
  }

  /** Returns all flag names that are currently enabled. */
  public enabledFlags(): FlagName[] {
    return (Array.from(this._flags.entries()) as [FlagName, boolean][])
      .filter(([, v]) => v)
      .map(([k]) => k);
  }
}

/** Singleton for use inside tests and utility modules. Override via constructor. */
export const defaultFlags = new FeatureFlags();
