import type { GuidedAction, GuidedBuildStep, GuidedQuestionView, GuidedSessionView } from "@codedrona/contracts";

/**
 * Chat rendering for guided sessions (06-guided-reveal-spec.md §4.2).
 * Pure functions with no `vscode` import: everything shown comes from the
 * vault's `GuidedSessionView`, so the chat can never show code a level hides,
 * and no model output is streamed to the learner.
 */

/** A button that sends `text` to `@coachela`, exactly as if the learner typed it. */
export interface ChatButton {
  title: string;
  text: string;
}

export interface RenderedChat {
  markdown: string;
  buttons: ChatButton[];
}

const LETTERS = "ABCDEFGH";

/** "write it myself" opens the scratch editor, a host action rather than a session action. */
export function isWriteMyself(raw: string): boolean {
  return /^write( it)? myself[.!]?$/i.test(raw.trim());
}

/** A fenced block whose fence cannot be closed by the content. */
export function fence(content: string, lang = ""): string {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${content}\n${ticks}`;
}

/** Escapes text from the model or the user so it renders as plain text. */
export function plain(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, "\\$1");
}

export function renderSession(view: GuidedSessionView): RenderedChat {
  const lines: string[] = [];
  const buttons: ChatButton[] = [];
  const total = view.pieces.length;

  if (view.message) lines.push(`_${plain(view.message)}_`, "");

  if (view.verification) {
    const v = view.verification;
    lines.push(v.kind === "own-code"
      ? "**Your version.** CoachELA writes it to the file, runs the command, then restores the file."
      : v.kind === "build"
        ? "**Check your step.** CoachELA has no quick checks for this step, so it can run the command on your files."
        : "**Checkpoint.** The project should build and pass its tests now.");
    if (v.status === "failed") {
      lines.push("", "The command failed:", fence(v.output || "(no output)"));
      buttons.push({ title: "Run again", text: "verify" }, { title: "Continue without verifying", text: "skip verify" });
    } else if (v.status === "awaiting-approval") {
      lines.push("", `Run \`${v.command.replace(/`/g, "'")}\` in the workspace?`);
      buttons.push({ title: "Run it", text: "verify" }, { title: "Skip verification", text: "skip verify" });
    }
    buttons.push({ title: "Abandon", text: "abandon" });
    return { markdown: lines.join("\n"), buttons };
  }

  switch (view.status) {
    case "ready":
      lines.push(
        view.mode === "build"
          ? `I've planned **${total} step(s)**. You will write each one yourself; I'll give the goal, check your code, and help when you ask.`
          : `I've prepared a solution in **${total} piece(s)**. Nothing has been written to your files yet.`,
        "",
        ...view.pieces.map((p) => `${p.order}. ${plain(p.title)}${p.checkpoint ? " _(checkpoint)_" : ""}`),
      );
      if (view.probes?.status === "needs-approval") {
        lines.push("", `To check ${view.probes.steps} step(s) by behavior, I run a few calls on my hidden solution and then on your code, in a temporary folder outside your workspace. Any version that behaves the same passes. This runs code on your machine.`);
        buttons.push({ title: "Allow checks to run code", text: "allow checks" }, { title: "Compare text only", text: "text only" });
      }
      if (view.keyCheck?.status === "available") {
        lines.push("", `${view.keyCheck.count} question(s) have answers CoachELA can confirm by running them. ` +
          "This runs code from the hidden solution on your machine, in a temporary folder outside your workspace.");
        buttons.push({ title: "Check answer keys", text: "check keys" });
      }
      buttons.push({ title: "Begin", text: "begin" }, { title: "Abandon", text: "abandon" });
      return { markdown: lines.join("\n"), buttons };
    case "stale":
      buttons.push({ title: "Regenerate remaining pieces", text: "regenerate" }, { title: "Abandon", text: "abandon" });
      return { markdown: lines.join("\n") || "_The session is out of date._", buttons };
    case "complete": {
      const s = view.summary;
      lines.push("**Session complete.**");
      if (s && s.built !== undefined) {
        lines.push(`${s.built} step(s) built by you, ${s.builtWithHelp} with help, ${s.shown} shown.`);
        if (s.linesTotal) lines.push(`You wrote about ${s.linesWritten} of ${s.linesTotal} changed lines yourself.`);
      } else if (s) {
        lines.push(`${s.applied} of ${s.total} pieces applied.`);
        if (s.questionsAsked > 0) lines.push(`${s.correctFirstTry} of ${s.questionsAsked} questions answered correctly on the first try.`);
      }
      return { markdown: lines.join("\n"), buttons };
    }
    case "abandoned":
      return { markdown: lines.join("\n") || "_Session abandoned._", buttons };
    default:
      break;
  }

  if (view.build) {
    renderBuildStep(view, view.build, lines, buttons);
    return { markdown: lines.join("\n"), buttons };
  }

  const cur = view.current;
  if (!cur) return { markdown: lines.join("\n"), buttons };
  const order = view.pieces.find((p) => p.id === cur.pieceId)?.order ?? 0;
  lines.push(`**Piece ${order} of ${total}: ${plain(cur.title)}** (\`${cur.file.replace(/`/g, "'")}\`)`, "");

  if (cur.feedback) {
    const label = cur.feedback.grade === "correct" ? "✅" : cur.feedback.grade === "partial" ? "🟡" : cur.feedback.grade === "skipped" ? "ℹ️" : "❌";
    lines.push(`${label} ${plain(cur.feedback.message)}`, "");
    if (cur.feedback.disputable) buttons.push({ title: "I think my answer was right", text: "dispute" });
  }

  if (cur.question) renderQuestion(cur.question, lines, buttons);
  if (cur.hint) lines.push(`💡 **Hint:** ${plain(cur.hint)}`, "");
  if (cur.skeleton) lines.push("The shape of the code, bodies hidden:", fence(cur.skeleton), "");
  if (cur.fillIn) {
    lines.push(
      `Fill in the ${cur.fillIn.blanks} missing line(s) marked \`____\`:`,
      fence(cur.fillIn.lines.join("\n")),
      "_Reply with the missing lines, one per line._",
      "",
    );
  }

  if (cur.reveal) {
    const r = cur.reveal;
    renderReveal(r, lines);
    if (r.risks.length) lines.push("", "**Risks:**", ...r.risks.map((t) => `- ${plain(t)}`));
    if (r.verification.length) lines.push("", "**How to verify:**", ...r.verification.map((t) => `- ${plain(t)}`));
    if (cur.ownVersionPassed) buttons.push({ title: "Apply my version", text: "apply mine" });
    buttons.push({ title: cur.ownVersionPassed ? "Apply CoachELA's version" : `Apply to ${cur.file}`, text: "apply" });
    if (cur.canWriteMyself) buttons.push({ title: "Check my version again", text: "check my version" });
    buttons.push({ title: "Abandon", text: "abandon" });
  } else {
    if (cur.canWriteMyself) {
      buttons.push({ title: "Write it myself", text: "write it myself" }, { title: "Check my version", text: "check my version" });
    }
    if (cur.question && (cur.level === "L0" || cur.level === "L1" || cur.level === "L2")) {
      buttons.push({ title: cur.level === "L0" ? "Hint" : "More help", text: "hint" });
    }
    buttons.push({ title: "Show me", text: "reveal" }, { title: "Skip question", text: "skip" });
  }
  return { markdown: lines.join("\n"), buttons };
}

function renderQuestion(q: GuidedQuestionView, lines: string[], buttons: ChatButton[]): void {
  lines.push(`**Question:** ${plain(q.prompt)}`, "");
  if (q.choices) {
    q.choices.forEach((c, i) => {
      lines.push(`**${LETTERS[i]}.** ${plain(c)}`);
      buttons.push({ title: `${LETTERS[i]}. ${c.length > 40 ? `${c.slice(0, 39)}…` : c}`, text: LETTERS[i] });
    });
    lines.push("");
  } else if (q.items) {
    lines.push(...q.items.map((item, i) => `${i + 1}. ${plain(item)}`), "", "_Reply with the numbers in the right order, e.g. `2 3 1`._", "");
  } else {
    lines.push(q.type === "explain" ? "_Reply with your explanation._" : "_Reply with the value._", "");
  }
}

function renderReveal(r: NonNullable<GuidedBuildStep["reveal"]>, lines: string[]): void {
  const ws = r.whyStack;
  lines.push(
    fence(r.diff, "diff"),
    "",
    `**What:** ${plain(ws.what)}`,
    `**Why:** ${plain(ws.why)}`,
    `**Why here:** ${plain(ws.whyHere)}`,
    `**Why not the alternative:** ${plain(ws.whyNot)}`,
    `**What breaks if changed:** ${plain(ws.whatBreaks)}`,
  );
}

/** Build mode (07-guided-build-spec.md): goal, then the phase's controls; code only at the rung that allows it. */
function renderBuildStep(view: GuidedSessionView, step: GuidedBuildStep, lines: string[], buttons: ChatButton[]): void {
  const order = view.pieces.find((p) => p.id === step.pieceId)?.order ?? 0;
  const where = `\`${step.file.replace(/`/g, "'")}\`${step.line !== undefined ? `, near line ${step.line + 1}` : ""}`;
  lines.push(`**Step ${order} of ${view.pieces.length}: ${plain(step.title)}** (${where})`, "", `🎯 **Goal:** ${plain(step.goal)}`, "");
  if (step.interface.length) lines.push("Your code must provide (other code relies on these names):", fence(step.interface.join("\n")), "");
  if (step.feedback && step.phase !== "done") {
    const label = step.feedback.grade === "correct" ? "✅" : step.feedback.grade === "skipped" ? "ℹ️" : "❌";
    lines.push(`${label} ${plain(step.feedback.message)}`, "");
  }
  if (step.phase === "priming") {
    if (step.question) renderQuestion(step.question, lines, buttons);
    if (step.hint) lines.push(`💡 **Hint:** ${plain(step.hint)}`, "");
    buttons.push({ title: "Skip question", text: "skip" });
    return;
  }
  if (step.phase === "done") {
    if (step.check) lines.push(`🎉 ${plain(step.check.message)}`, "");
    if (step.reveal) {
      lines.push("CoachELA's version, to compare with yours:");
      renderReveal(step.reveal, lines);
    }
    buttons.push({ title: "Next step", text: "next" });
    return;
  }
  if (step.check?.verdict === "not-yet") {
    lines.push(`❌ ${plain(step.check.message)}`, "");
    if (step.check.canMarkBuilt) buttons.push({ title: "Mark as built", text: "mark built" });
  }
  if (step.hint) lines.push(`💡 **Hint:** ${plain(step.hint)}`, "");
  if (step.concept) lines.push(`🧠 **Concept: ${plain(step.concept.name)}.** ${plain(step.concept.idea)}`, "");
  if (step.skeleton) lines.push("The shape of the code, bodies hidden. Type it in your file and fill in the bodies:", fence(step.skeleton), "");
  if (step.fillIn) {
    lines.push(`Type this into your file, writing the ${step.fillIn.blanks} line(s) marked \`____\` yourself:`, fence(step.fillIn.lines.join("\n")), "");
  }
  if (step.reveal) {
    renderReveal(step.reveal, lines);
    lines.push("");
    buttons.push({ title: "Insert for me (counts as shown)", text: "insert" });
  }
  lines.push(`_Write it in your file at the marked line, then reply \`check\`._`);
  buttons.push({ title: "Check", text: "check" });
  if (step.help !== "H5") buttons.push({ title: "I'm stuck", text: "stuck" }, { title: "Show me", text: "show me" });
  buttons.push({ title: "Skip step", text: "skip" });
}

/** A typed answer to a question, or undefined when the text does not fit it. */
function parseAnswer(pieceId: string, q: GuidedQuestionView, text: string): GuidedAction | undefined {
  if (!text) return undefined;
  if (q.choices) {
    const letter = /^([a-h])[.)]?$/i.exec(text);
    const number = /^(\d)$/.exec(text);
    const index = letter ? LETTERS.indexOf(letter[1].toUpperCase()) : number ? Number(number[1]) - 1 : -1;
    return index >= 0 && index < q.choices.length ? { type: "answer", pieceId, answer: { kind: "choice", index } } : undefined;
  }
  if (q.items) {
    const nums = (text.match(/\d+/g) ?? []).map((n) => Number(n) - 1);
    return nums.length === q.items.length ? { type: "answer", pieceId, answer: { kind: "order", order: nums } } : undefined;
  }
  return { type: "answer", pieceId, answer: { kind: "text", text } };
}

/** Build-mode chat words (07 §4.2). */
function parseBuild(step: GuidedBuildStep, word: string, text: string): GuidedAction | undefined {
  const pieceId = step.pieceId;
  if (step.phase === "done") return word === "next" || word === "next step" || word === "continue" ? { type: "next", pieceId } : undefined;
  if (step.phase === "priming") {
    if (word === "skip" || word === "skip question") return { type: "skip", pieceId };
    return step.question ? parseAnswer(pieceId, step.question, text) : undefined;
  }
  switch (word) {
    case "check":
    case "check it":
    case "done":
      return { type: "check", pieceId };
    case "stuck":
    case "i'm stuck":
    case "im stuck":
    case "help":
      return step.help === "H5" ? undefined : { type: "stuck", pieceId };
    case "show me":
    case "reveal":
      return { type: "reveal", pieceId };
    case "insert":
    case "insert for me":
      return step.help === "H5" ? { type: "insert", pieceId } : undefined;
    case "mark built":
    case "mark as built":
      return step.check?.canMarkBuilt ? { type: "mark-built", pieceId } : undefined;
    case "skip":
    case "skip step":
      return { type: "skip", pieceId };
  }
  return undefined;
}

/**
 * Turns a chat message into a session action. Control words win; otherwise
 * the text is read as an answer of the kind the current level expects.
 * Undefined when the text does not fit (the caller then re-shows the piece).
 */
export function parseChatInput(view: GuidedSessionView, raw: string): GuidedAction | undefined {
  const text = raw.trim();
  const word = text.toLowerCase().replace(/[.!]$/, "");
  const pieceId = view.current?.pieceId;

  if (word === "abandon") return { type: "abandon" };
  if (view.verification) {
    if (word === "verify" || word === "run" || word === "run again") return { type: "verify" };
    if (word === "skip verify" || word === "skip verification" || word === "continue") return { type: "skip-verify" };
    return undefined;
  }
  if (view.status === "ready") {
    if (word === "check keys" || word === "check answer keys") return view.keyCheck?.status === "available" ? { type: "check-keys" } : undefined;
    if (word === "allow checks") return view.probes?.status === "needs-approval" ? { type: "allow-probes" } : undefined;
    if (word === "text only") return view.probes?.status === "needs-approval" ? { type: "decline-probes" } : undefined;
    return word === "begin" || word === "start" ? { type: "start" } : undefined;
  }
  if (view.status === "stale") return word === "regenerate" ? { type: "regenerate" } : undefined;
  if (view.status === "active" && view.build) return parseBuild(view.build, word, text);
  if (view.status !== "active" || !pieceId || !view.current) return undefined;

  switch (word) {
    case "hint":
    case "more help":
      return { type: "hint", pieceId };
    case "reveal":
    case "show me":
      return { type: "reveal", pieceId };
    case "skip":
    case "skip question":
      return { type: "skip", pieceId };
    case "apply":
      return { type: "apply", pieceId };
    case "dispute":
      return { type: "dispute", pieceId };
    case "check my version":
    case "check mine":
      // The host fills in the code from the scratch editor it opened for this piece.
      return view.current.canWriteMyself ? { type: "submit-own", pieceId } : undefined;
    case "apply mine":
    case "apply my version":
      return view.current.ownVersionPassed ? { type: "apply-own", pieceId } : undefined;
  }

  const cur = view.current;
  if (cur.fillIn) {
    const values = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return { type: "answer", pieceId, answer: { kind: "blanks", values } };
  }
  return cur.question ? parseAnswer(pieceId, cur.question, text) : undefined;
}
