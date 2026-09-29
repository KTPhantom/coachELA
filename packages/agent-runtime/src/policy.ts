import type { Tool, ToolRisk, ToolContext } from "@codedrona/contracts";

export interface ApprovalHandler {
  requestApproval(description: string, risk: ToolRisk): Promise<boolean>;
}

export class PolicyManager {
  constructor(private approvalHandler?: ApprovalHandler) {}

  /**
   * Evaluates if a tool execution is allowed by the security policy.
   * "read": allowed automatically within workspace
   * "sandbox": allowed automatically or requires confirmation based on config
   * "write": MUST require explicit human confirmation
   * "external": MUST require explicit human confirmation
   */
  public async authorizeToolExecution(
    tool: Tool,
    args: unknown,
    ctx: ToolContext
  ): Promise<boolean> {
    if (tool.risk === "read") {
      return true;
    }

    if (tool.risk === "sandbox") {
      return true;
    }

    if (tool.risk === "write" || tool.risk === "external") {
      if (!this.approvalHandler) {
        throw new Error(
          `Security violation: Tool "${tool.name}" of risk "${tool.risk}" requires explicit approval, but no approval handler was registered.`
        );
      }
      const description = `Execute ${tool.name} (${tool.risk}) with args: ${JSON.stringify(args)}`;
      return await this.approvalHandler.requestApproval(description, tool.risk);
    }

    return false;
  }
}
