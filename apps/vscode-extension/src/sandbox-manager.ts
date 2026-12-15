import * as vscode from "vscode";
import * as cp from "child_process";
import { DiffManager, type AppliedChangeRecord } from "./diff-manager.js";

export interface SandboxResult {
  /** Whether all tests passed */
  passed: boolean;
  /** Raw stdout + stderr from the test runner */
  output: string;
  /** Elapsed milliseconds */
  durationMs: number;
  /** Whether the change was successfully reverted after the run */
  reverted: boolean;
  changeId: string;
  taskId: string;
  blockId: string;
}

export interface SandboxRunParams {
  taskId: string;
  blockId: string;
  fileRelativePath: string;
  newContent: string;
  summary: string;
  /**
   * Command to run inside the workspace root after applying the patch.
   * Defaults to "pnpm test --run" which works for the Vitest setup in this
   * monorepo. The extension host may override this per workspace setting.
   */
  testCommand?: string;
  /** Timeout in milliseconds for the test runner. Default: 30 000 */
  timeoutMs?: number;
}

/**
 * SandboxManager implements the "what-if" flow described in the M4 spec:
 *   1. Apply a proposed patch via DiffManager (respects the existing gate).
 *   2. Run the project's test suite in a child process.
 *   3. Capture result (pass/fail + output).
 *   4. Always revert the patch — the diff is never left applied.
 *
 * This is intentionally isolated from the normal diff-approval path; its
 * AppliedChangeRecord never ends up in the undo stack that the user sees.
 */
export class SandboxManager {
  private readonly _diff: DiffManager;

  constructor(diffManager: DiffManager) {
    this._diff = diffManager;
  }

  /**
   * Runs a what-if sandbox experiment.
   *
   * Safe by construction: regardless of whether the test run succeeds, throws,
   * or times out, `revertChange` is called in the finally block so the
   * workspace is always left clean.
   */
  public async runExperiment(params: SandboxRunParams): Promise<SandboxResult> {
    const testCommand = params.testCommand ?? "pnpm test --run";
    const timeoutMs = params.timeoutMs ?? 30_000;

    let record: AppliedChangeRecord | undefined;
    const startTime = Date.now();

    try {
      // 1. Apply the patch
      record = await this._diff.applyBlockChange({
        taskId: params.taskId,
        blockId: params.blockId,
        fileRelativePath: params.fileRelativePath,
        newContent: params.newContent,
        summary: `[sandbox] ${params.summary}`,
      });

      // 2. Run tests
      const { output, passed } = await this.runCommand(testCommand, timeoutMs);
      const durationMs = Date.now() - startTime;

      return {
        passed,
        output,
        durationMs,
        reverted: false,  // set in finally
        changeId: record.changeId,
        taskId: params.taskId,
        blockId: params.blockId,
      };
    } finally {
      // 3. Always revert
      if (record) {
        try {
          await this._diff.revertChange(record.changeId);
        } catch {
          // revert failure is logged but does not mask the original result
          vscode.window.showWarningMessage(
            `CoachELA Sandbox: Could not revert sandbox change "${record.changeId}". Please undo manually.`
          );
        }
      }
    }
  }

  /**
   * Runs a command in the workspace root and reports whether it exited with 0.
   * Callers must have the user's approval first; this never applies changes.
   */
  public runCommand(
    command: string,
    timeoutMs: number
  ): Promise<{ output: string; passed: boolean }> {
    return new Promise((resolve) => {
      const workspaceRoot =
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();

      const [cmd, ...args] = command.split(/\s+/);
      const child = cp.spawn(cmd, args, {
        cwd: workspaceRoot,
        shell: true,
        env: { ...process.env },
      });

      const chunks: string[] = [];
      child.stdout.on("data", (d: Buffer) => chunks.push(d.toString()));
      child.stderr.on("data", (d: Buffer) => chunks.push(d.toString()));

      const timer = setTimeout(() => {
        child.kill();
        resolve({
          output: chunks.join("") + "\n[SANDBOX] Command timed out.",
          passed: false,
        });
      }, timeoutMs);

      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          output: chunks.join(""),
          passed: code === 0,
        });
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({
          output: `[SANDBOX] Failed to start command: ${err.message}`,
          passed: false,
        });
      });
    });
  }
}
