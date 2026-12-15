# Guided Build Specification

Status: B1 implemented, 2026-12-15. Builds on [06-guided-reveal-spec.md](06-guided-reveal-spec.md) and changes its default.

## 1. Summary

In **Build mode** the learner writes every line of the change themselves, in their own file. CoachELA still generates the complete solution up front, but only as a hidden answer key and map. It leads the learner through the change one step at a time: it states the goal, primes the idea with a question, checks what the learner typed against the hidden solution's *behavior*, and answers mistakes with questions about the learner's own code. Revealing CoachELA's code is the last rung of help, and it is recorded as *shown*, not *built*.

Guided reveal (spec 06) stays available as **Fast mode**.

## 2. Why

Spec 06 teaches the learner to read AI code: they answer a question, then CoachELA writes the code. The learner's brain is in the loop only as a grader. Learning research (the generation effect, retrieval practice, productive struggle) and the product's thesis say the opposite: people learn what they produce, not what they approve. The "eureka" moment comes when *you* make the line work. Build mode is designed so that this happens on every step and AI never does the thinking for the learner.

## 3. Goals and non-goals

**Goals**
- The code in the learner's files comes from the learner's keyboard. CoachELA never writes into the project in Build mode, except **Insert for me** after a full reveal, which is recorded as shown.
- Any correct solution passes, not only CoachELA's. Checks compare behavior first and text second.
- Feedback on a wrong attempt is a question or a fact about the learner's code ("your code returns `Infinity` for `divide(1, 0)`"), never CoachELA's code.
- Every step ends with the learner naming or seeing the idea they just used (the Why Stack, shown *after* they built it).
- The session reports how much the learner built versus was shown.

**Non-goals (this rollout)**
- Whole-project planning from a project idea (rollout B3, §12).
- Languages other than JavaScript, TypeScript, and Python for behavior checks. Other languages fall back to text and model checks (§7).
- Grading as an exam. As in spec 06, scores are guidance.

## 4. User experience

### 4.1 Example walkthrough

Task: "Make `divide` reject a zero divisor, and test it."

1. CoachELA prepares the hidden solution and shows the plan as **goals**, not code: "1. `divide` refuses a zero divisor. 2. A test proves it."
2. **Step 1: frame.** "Goal: when `b` is 0, `divide` should fail loudly instead of returning a number. You'll write it in `divide` in `src/calc.ts`." The editor marks the spot with a *Write here* marker (a decoration; the file is not changed).
3. **Prime.** "What should `divide(1, 0)` do after your change?" A) return `Infinity` B) throw an error C) return `0`. The learner answers B. If they answer wrong, the usual hint applies. The question leads into writing; it never unlocks code.
4. **Write.** The learner types `if (b === 0) throw new Error("no zero");` at the marker and clicks **Check** (sidebar, chat, or the marker's CodeLens).
5. **Check.** CoachELA runs the step's probes (§7.2) against the learner's file in a temporary folder: `divide(1, 0)` throws an `Error` (expected), and `divide(6, 3)` returns `2` (expected). All match: the step is **built**.
6. **Eureka.** "You wrote a *guard clause*: check the bad input first, so the rest of the function can trust it." Then the Why Stack. Concepts used: `input-validation` (mastery up).
7. If instead they had written the guard *after* `return a / b;`, the probe shows `divide(1, 0)` returns `Infinity`. CoachELA says: "Your code returns `Infinity` for `divide(1, 0)`. Which line runs first, your check or the division?" The learner moves the line and checks again.

### 4.2 Session controls

`Check` · `I'm stuck` (next help rung) · `Show me` (full reveal, recorded as shown) · `Skip step` · `Pause` · `Abandon`

## 5. Modes

| Mode | Who writes the code | Questions |
|---|---|---|
| **Build** (default) | The learner, in their own file. | A priming question before a step when its concepts are weak or new (the Balanced rule from spec 06 §5: mastery < 0.6, a misconception, or no history). Mastered concepts go straight to writing. |
| **Fast** | CoachELA, per piece, with Apply (spec 06 Fast mode). | None per piece. |

Spec 06's Teach and Balanced modes are folded into Build: their question policy becomes Build's priming rule. The `coachela.revealMode` setting becomes `build | fast`; the old values `teach` and `balanced` are read as `build`.

## 6. Steps

A **step** is a spec 06 piece (same decomposition, ordering, contracts, and vault) plus what the learner needs in order to write it without seeing it:

| Field | Source | Shown |
|---|---|---|
| `goal` | Model, from the piece's Why Stack `what`, rewritten as an outcome. Leak-checked against the piece's added lines (spec 06 `leaksCode`). | Always |
| `interface` | Deterministic: names and signatures the piece adds that later steps or tests use (e.g. `export function modulo(a: number, b: number): number`). The learner needs them, and they are not the solution. | Always |
| `location` | Deterministic: the file, plus the line where the piece goes in the learner's current file (placed with the R3 rebase). | Always (marker) |
| `probes` | §7.2 | Only as results, after a check |
| `question` | Spec 06 Question Agent (priming only) | Per §5 |
| `skeleton`, `fillIn`, `diff` | Spec 06 scaffolds | Only at their help rung (§8) |

## 7. Checking the learner's code

A check reads the learner's current file. Because the learner writes in place, their file *is* the attempt. Checks run in this order and stop at the first verdict:

### 7.1 Same code
`sameCode(learner file, hidden solution placed in learner file)` (R4) → **built**.

### 7.2 Behavior probes (JS, TS, Python)
- At preparation, a **Probe Agent** proposes 2–5 expressions per step that exercise its behavior, e.g. `divide(6, 3)` and `divide(1, 0)`.
- The **expected results come from running them**, not from the model: each probe runs against the hidden solution as of that step, in a temporary folder outside the workspace (the R4 key checker). Probes that cannot run, or that give different results on repeated runs, are dropped.
- Results are values as printed, or `throws <ErrorName>` (the message is ignored).
- Running the hidden solution needs approval once per session, as with R4 key checks. If the learner declines, checks fall back to §7.3.
- On **Check**, the same probes run against the learner's files (current workspace, temporary folder). All match → **built**. Any mismatch → feedback (§7.4) with the first failing probe: the expression, what their code gives, and what the goal requires. That is a fact about behavior the goal already states, not CoachELA's code.
- At checkpoint steps, the verify command also runs (spec 06 §6.2), with approval.

### 7.3 Model check (no probes)
For other languages, or when probes are unavailable, the **Mentor Agent** (§9) compares the learner's change with the hidden diff and returns `built`, `not-yet`, or `unsure`. `unsure` is treated as `not-yet`, with a softer message and a **Mark as built** control (logged, like a dispute in spec 06 §7.2).

### 7.4 Feedback on `not-yet`
1. **Probe fact** (deterministic): "Your code returns `Infinity` for `divide(1, 0)`; the goal needs it to fail."
2. **Socratic question** (Mentor Agent, B2): one question about the learner's own lines, optionally pointing at a line. It never quotes the hidden solution: its text is leak-checked against the hidden added lines that do not already appear in the learner's file, and rejected text is replaced by the probe fact alone.
3. Errors (syntax errors, exceptions on import) are shown as the runtime reported them. CoachELA asks what the message means instead of fixing it.

## 8. Help ladder

`I'm stuck` climbs one rung. Each rung keeps the learner writing.

| Rung | Shown | Notes |
|---|---|---|
| H1 Question | A guiding question about the goal (the priming question's hint, or a Mentor question about their current attempt in B2). | No code. |
| H2 Concept | The concept's name and a one-line idea ("a guard clause checks bad input first"). | No code. |
| H3 Skeleton | Spec 06 L2 skeleton: structure, bodies hidden. | The learner types it. |
| H4 Fill-in | Spec 06 L3: the piece with 1–3 key lines blanked. | The learner types it into their file, blanks included. |
| H5 Show me | The full piece diff and Why Stack. | **Insert for me** applies it through the R3 placement, recorded as *shown*. The learner may also type it. |

`Show me` jumps straight to H5 at any time, without confirmation (spec 06 rule). Wrong checks do not climb the ladder on their own; only the learner decides when they want more help. Productive struggle is the point.

## 9. Agents

| Agent | Role |
|---|---|
| Solution, Decomposer, Explainability, Reviewer, Question | Unchanged (spec 06). |
| **Goal Writer** (new, B1) | Turns each piece's Why Stack into a goal sentence. Leak-checked. It may run in the same call as the Question Agent. |
| **Probe Agent** (new, B1) | Proposes probe expressions per step. It never states expected values; those come from execution. |
| **Mentor Agent** (new, B2) | Socratic questions and model checks, grounded only in: the step goal, the hidden piece diff, the learner's change, and probe results. It must ask, not tell, and must not quote hidden code. |

## 10. Learning State integration

| Event | Learning event |
|---|---|
| Step built by the learner | `modified` (grade `correct`), weighted above a reveal |
| Step built after H3/H4 help | `modified` (grade `partial`) |
| Step shown (H5) or inserted | `seen` |
| Probe mismatch whose Mentor diagnosis names a wrong belief | `misconception-detected` |
| Checkpoint verify passed | `tested` |

**Session summary:** steps built / built with help / shown, plus "*N* of *M* changed lines written by you".

## 11. Drift

In Build mode the learner's code is expected to differ from CoachELA's. After each built step, the learner's file is the new baseline:
- Later steps are placed with the R3 rebase.
- On a conflict, the remaining steps are regenerated against the learner's code (R3/R4 regenerate). The learner sees "CoachELA re-planned the next steps around your code."
- Probes for later steps are re-derived after regeneration.

## 12. Rollout

| Step | Scope |
|---|---|
| **B1** ✅ | Build mode as default (Fast kept): step goal and interface, *Write here* marker, Check by same code and behavior probes, probe-fact feedback, help ladder H1–H5 with Insert for me, built/shown summary, sidebar and `@coachela`. *(B1 decisions: a wrong priming answer gets the hint and one retry, then writing starts; a finished step stays open with the eureka message and CoachELA's version until **Next step**; Check also re-runs earlier steps' probes and reports a regression by step; a step without probes is checked with the verify command after approval, or the learner may **Mark as built**, recorded as unchecked; help up to H2 still counts as built; Teach and Balanced stay in the engine, hidden from the UI, until Build is proven; drift does not trigger regeneration yet (§11): probes compare behavior, so later steps still check correctly, and only the marker line and same-code shortcut depend on placement.)* |
| **B2** | Mentor Agent: Socratic questions on the learner's code, model checks for languages without probes, debugging by questions on failing checks. |
| **B3** | Project mode: start from a project idea; the learner and CoachELA agree on the step plan together (the learner proposes parts first), then each step runs in Build mode. |

## 13. Open questions

1. Should probe expected values be shown before the learner writes (as a mini-spec, test-first style) or only after a failed check?
2. Should a learner be able to swap CoachELA's interface (e.g. rename a function) and have later steps follow their names?
3. How much struggle before CoachELA *offers* help (it never forces it): after N failed checks, or after a time without edits?
