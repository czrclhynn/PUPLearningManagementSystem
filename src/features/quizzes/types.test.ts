import { describe, expect, it } from "vitest";
import { isQuiz, num, toQuizResult, type ResultResponse } from "./types";

const question = {
  id: "q1",
  kind: "multiple_choice" as const,
  prompt: "Capital of France?",
  choices: ["Paris", "Rome"],
  points: 1,
  position: 0,
};

describe("toQuizResult", () => {
  it("returns null when there is no attempt", () => {
    expect(toQuizResult(null)).toBeNull();
    expect(toQuizResult(undefined)).toBeNull();
    expect(toQuizResult({ questions: [] })).toBeNull();
  });

  it("flattens the nested attempt summary", () => {
    expect(
      toQuizResult({ attempt: { score: "8", total_points: "10", needs_review: true } }),
    ).toEqual({ score: "8", total_points: "10", needs_review: true, questions: [] });
  });

  it("defaults a missing score to null and tolerates null questions", () => {
    const result = toQuizResult({ attempt: { total_points: 5 }, questions: null });
    expect(result?.score).toBeNull();
    expect(result?.questions).toEqual([]);
  });

  it("maps given_answer to answer and max_points to points per question", () => {
    const response: ResultResponse = {
      attempt: { score: 1 },
      questions: [{ ...question, given_answer: 0, correct_answer: 0, max_points: "2" }],
    };
    const [mapped] = toQuizResult(response)!.questions!;
    expect(mapped).toMatchObject({ id: "q1", answer: 0, correct_answer: 0, points: "2" });
  });

  it("keeps the question's own points when max_points is absent and never invents answers", () => {
    const [mapped] = toQuizResult({ attempt: {}, questions: [question] })!.questions!;
    expect(mapped!.points).toBe(1);
    expect(mapped!.answer).toBeUndefined();
    expect(mapped!.correct_answer).toBeUndefined();
  });
});

describe("quiz helpers", () => {
  it("coerces numeric strings and treats missing values as zero", () => {
    expect(num("7.5")).toBe(7.5);
    expect(num(null)).toBe(0);
    expect(num(undefined)).toBe(0);
  });

  it("detects quiz activities by kind", () => {
    expect(isQuiz({ kind: "quiz" })).toBe(true);
    expect(isQuiz({ kind: "assignment" })).toBe(false);
    expect(isQuiz({})).toBe(false);
  });
});
