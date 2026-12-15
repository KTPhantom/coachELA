import * as vscode from "vscode";
import type { GuidedSessionView, RevealMode } from "@codedrona/contracts";
import type { GuidedController } from "./coach-webview.js";
import { isWriteMyself, parseChatInput, renderSession } from "./chat-format.js";

export const CHAT_PARTICIPANT_ID = "coachela.coach";

/**
 * `@coachela` in the editor's chat panel (06-guided-reveal-spec.md §4.2).
 * It runs the same guided sessions as the sidebar. Every reply is rendered
 * from the session view; model output is never streamed to the learner.
 */
export function registerChatParticipant(
  guided: GuidedController,
  defaultMode: () => RevealMode,
  onView: (view: GuidedSessionView) => void
): vscode.Disposable {
  if (!vscode.chat?.createChatParticipant) return { dispose: () => undefined };

  let current: GuidedSessionView | undefined;
  const finished = (view?: GuidedSessionView) => !view || view.status === "complete" || view.status === "abandoned";

  const reply = (stream: vscode.ChatResponseStream, view: GuidedSessionView) => {
    current = view;
    onView(view);
    const rendered = renderSession(view);
    stream.markdown(rendered.markdown);
    for (const b of rendered.buttons) {
      stream.button({ title: b.title, command: "workbench.action.chat.open", arguments: [{ query: `@coachela ${b.text}` }] });
    }
  };

  const handler: vscode.ChatRequestHandler = async (request, _context, stream) => {
    const text = request.prompt.trim();
    // The sidebar may have moved the session on since the last chat turn.
    if (current) current = guided.view(current.sessionId) ?? current;
    try {
      if (request.command === "resume") {
        const latest = guided.saved()[0];
        if (!latest) {
          stream.markdown("No saved guided sessions in this workspace. Start one with `/new <task>`.");
          return {};
        }
        const resumed = await guided.resume(latest.sessionId);
        if ("reason" in resumed) stream.markdown(`Could not resume: ${resumed.reason}`);
        else reply(stream, resumed.view);
        return {};
      }
      if (request.command !== "new" && !finished(current) && current) {
        if (isWriteMyself(text) && current.current?.canWriteMyself) {
          await guided.writeMyself(current.sessionId, current.current.pieceId);
          stream.markdown("_A scratch copy of the file is open. Write the piece there, then reply `check my version`._\n\n");
          reply(stream, current);
          return {};
        }
        const action = parseChatInput(current, text);
        if (action) {
          reply(stream, await guided.act(current.sessionId, action));
          return {};
        }
        if (text) {
          stream.markdown("_That doesn't fit the current step. Answer the question, use a button, or start over with `/new <task>`._\n\n");
        }
        reply(stream, current);
        return {};
      }
      if (!text) {
        stream.markdown("Describe what you want to build, e.g. `@coachela add input validation to divide()`.");
        return {};
      }
      stream.progress("Preparing your guided session… (nothing is written to your files until you apply a piece)");
      const result = await guided.start(text, defaultMode());
      if ("reason" in result) {
        stream.markdown(`Could not start: ${result.reason}`);
        return {};
      }
      reply(stream, result.view);
    } catch (error) {
      stream.markdown(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {};
  };

  const participant = vscode.chat.createChatParticipant(CHAT_PARTICIPANT_ID, handler);
  participant.iconPath = new vscode.ThemeIcon("mortar-board");
  return participant;
}
