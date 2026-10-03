import * as vscode from "vscode";

/**
 * ActivationGuard measures extension activation wall-clock time and surfaces
 * a warning notification when the threshold is exceeded.
 *
 * Satisfies the non-functional requirement from 01-product-spec.md §8:
 *   "Extension activation under 500 ms for a small workspace and no blocking
 *    scan on startup."
 *
 * Usage:
 *   const guard = new ActivationGuard();
 *   // ... all synchronous setup work ...
 *   guard.finish();     // logs time; warns if > threshold
 */
export class ActivationGuard {
  private readonly _startMs: number;
  private readonly _thresholdMs: number;
  private _finished = false;

  constructor(thresholdMs = 500) {
    this._startMs = Date.now();
    this._thresholdMs = thresholdMs;
  }

  /**
   * Call once all synchronous activation work is done.
   * Returns elapsed milliseconds.
   */
  public finish(): number {
    if (this._finished) return 0;
    this._finished = true;
    const elapsed = Date.now() - this._startMs;

    const channel = vscode.window.createOutputChannel("CodeDrona");
    channel.appendLine(
      `[Activation] Extension activated in ${elapsed} ms (threshold: ${this._thresholdMs} ms)`
    );

    if (elapsed > this._thresholdMs) {
      channel.appendLine(
        `[Activation] ⚠  Activation exceeded ${this._thresholdMs} ms. ` +
        `Consider deferring heavy analysis to post-activation.`
      );
      channel.show(false); // show without taking focus
      vscode.window.showWarningMessage(
        `CodeDrona: Extension activated slowly (${elapsed} ms). ` +
        `Heavy workspace scanning has been deferred to first use.`
      );
    }

    return elapsed;
  }

  /** Elapsed ms since construction (non-destructive, for testing). */
  public elapsed(): number {
    return Date.now() - this._startMs;
  }
}

/**
 * LazyService wraps an expensive factory behind a once-initialised getter.
 * Use this for services that are only needed after the first user interaction,
 * keeping activation time below the 500 ms target.
 *
 * Example:
 *   const lazyGraph = new LazyService(() => new GraphProjectionService());
 *   // ... later, on first use ...
 *   const svc = lazyGraph.get();
 */
export class LazyService<T> {
  private _instance: T | undefined;

  constructor(private readonly _factory: () => T) {}

  public get(): T {
    if (!this._instance) {
      this._instance = this._factory();
    }
    return this._instance;
  }

  public isInitialised(): boolean {
    return this._instance !== undefined;
  }
}
