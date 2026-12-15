import type { AnswerGrade } from "@codedrona/contracts";
import type { ChoiceQuestion, OrderQuestion, ValueQuestion } from "../agents/question-agent.js";

/**
 * Deterministic graders (06-guided-reveal-spec.md §7.1). Typed answers are
 * normalized before comparison; a typed answer that is close but not equal is
 * a near-miss, which the engine may send to the Answer Grader (§7.2).
 */
export interface GradeResult {
  grade: AnswerGrade;
  reason: string;
  /** A typed answer close to the key; eligible for model judgment. */
  nearMiss?: boolean;
}

/** Similarity (0–1) at or above which a typed answer counts as a near-miss. */
const NEAR_MISS_SIMILARITY = 0.75;

/** Trim, collapse whitespace, case-fold, strip wrapping quotes and a trailing semicolon. */
export function normalizeAnswer(text: string): string {
  let t = text.trim().replace(/\s+/g, " ").replace(/;$/, "").trim();
  const quoted = /^(["'`])(.*)\1$/.exec(t);
  if (quoted) t = quoted[2];
  return t.toLowerCase();
}

/** True when two typed answers mean the same value after normalization. */
export function answersMatch(answer: string, key: string): boolean {
  const a = normalizeAnswer(answer);
  const k = normalizeAnswer(key);
  if (a === k) return true;
  const numA = Number(a);
  const numK = Number(k);
  return a !== "" && k !== "" && !Number.isNaN(numA) && !Number.isNaN(numK) && numA === numK;
}

/** Levenshtein-based similarity of two normalized strings, 0–1. */
export function similarity(a: string, b: string): number {
  const x = normalizeAnswer(a);
  const y = normalizeAnswer(b);
  if (x === y) return 1;
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

export function gradeChoice(question: ChoiceQuestion, index: number): GradeResult {
  const key = question.choices[question.answerIndex];
  return index === question.answerIndex
    ? { grade: "correct", reason: question.explanation }
    : { grade: "incorrect", reason: `The answer is "${key}". ${question.explanation}` };
}

export function gradeValue(question: ValueQuestion, text: string): GradeResult {
  if (answersMatch(text, question.answerKey)) return { grade: "correct", reason: question.explanation };
  const label = question.keyVerified ? "The answer is" : "The expected answer (not executed) is";
  return {
    grade: "incorrect",
    reason: `${label} "${question.answerKey}". ${question.explanation}`,
    nearMiss: similarity(text, question.answerKey) >= NEAR_MISS_SIMILARITY,
  };
}

/**
 * `order` lists, first to last, indices into the items as they were SHOWN
 * (`question.shown`). Correct when it rebuilds the true sequence; partial when
 * at least half the steps are in the right place.
 */
export function gradeOrder(question: OrderQuestion, order: readonly number[]): GradeResult {
  const n = question.items.length;
  const valid = order.length === n && new Set(order).size === n && order.every((i) => Number.isInteger(i) && i >= 0 && i < n);
  if (!valid) return { grade: "incorrect", reason: `Place all ${n} steps exactly once. ${question.explanation}` };
  const sequence = order.map((shownIndex) => question.shown[shownIndex]);
  const inPlace = sequence.filter((itemIndex, position) => itemIndex === position).length;
  if (inPlace === n) return { grade: "correct", reason: question.explanation };
  const answer = question.items.map((item, i) => `${i + 1}. ${item}`).join("  ");
  return {
    grade: inPlace * 2 >= n ? "partial" : "incorrect",
    reason: `${inPlace} of ${n} steps were in the right place. The order is: ${answer}. ${question.explanation}`,
  };
}

/** L3 fill-in: every blank must match its hidden line after normalization. */
export function gradeFillIn(answers: readonly string[], values: readonly string[]): GradeResult {
  if (values.length !== answers.length) {
    return { grade: "incorrect", reason: `Fill in all ${answers.length} blank(s).` };
  }
  const matches = answers.map((key, i) => answersMatch(values[i] ?? "", key));
  const correct = matches.filter(Boolean).length;
  if (correct === answers.length) return { grade: "correct", reason: "Every blank matches the staged code." };
  const close = answers.every((key, i) => matches[i] || similarity(values[i] ?? "", key) >= NEAR_MISS_SIMILARITY);
  return {
    grade: correct > 0 ? "partial" : "incorrect",
    reason: `${correct} of ${answers.length} blank(s) match the staged code.`,
    nearMiss: close,
  };
}

/**
 * Write it myself (spec §7.1): two versions of a file count as the same code
 * when they differ only in line endings, trailing spaces, or blank lines.
 * Indentation is kept, since it is meaningful in Python and YAML.
 */
export function sameCode(a: string, b: string): boolean {
  const lines = (text: string) => text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
  const x = lines(a);
  const y = lines(b);
  return x.length === y.length && x.every((line, i) => line === y[i]);
}
