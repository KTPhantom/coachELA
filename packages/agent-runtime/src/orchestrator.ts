export type OrchestratorState =
  | "Intake"
  | "Analyze"
  | "Plan"
  | "AwaitApproval"
  | "Generate"
  | "Explain"
  | "Validate"
  | "AwaitDiffApproval"
  | "Apply"
  | "Verify"
  | "Teach"
  | "Complete"
  | "NeedsAttention";

export interface TaskLifecycleEvent {
  taskId: string;
  previousState: OrchestratorState;
  newState: OrchestratorState;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

export class TaskStateMachine {
  private currentState: OrchestratorState = "Intake";
  private history: TaskLifecycleEvent[] = [];

  constructor(public readonly taskId: string) {}

  public getState(): OrchestratorState {
    return this.currentState;
  }

  public getHistory(): readonly TaskLifecycleEvent[] {
    return this.history;
  }

  public transition(next: OrchestratorState, metadata?: Record<string, unknown>): void {
    const prev = this.currentState;
    this.currentState = next;
    this.history.push({
      taskId: this.taskId,
      previousState: prev,
      newState: next,
      timestamp: new Date().toISOString(),
      metadata,
    });
  }
}
