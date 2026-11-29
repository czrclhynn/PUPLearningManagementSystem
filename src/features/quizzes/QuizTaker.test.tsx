import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { QuizTaker } from "./QuizTaker";
import type { AttemptStart, ResultResponse } from "./types";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const session: AttemptStart = {
  attempt: { id: "at1", attempt_no: 1, started_at: "2026-03-01T00:00:00.000Z", deadline: null },
  questions: [
    {
      id: "q1",
      kind: "multiple_choice",
      prompt: "Capital of France?",
      choices: ["Paris", "Rome"],
      points: 1,
      position: 0,
    },
  ],
  saved_answers: {},
};
const hiddenResult: ResultResponse = {
  attempt: { score: "0", total_points: "1", needs_review: false },
  answers_revealed: false,
  questions: [{ ...session.questions[0]!, given_answer: 0, max_points: 1 }],
};

function mockResult(result: ResultResponse | Error) {
  apiMock.mockImplementation(async (path) => {
    if (path.endsWith("/result")) {
      if (result instanceof Error) throw result;
      return result;
    }
    return undefined;
  });
}
function setup() {
  const onFinished = vi.fn();
  render(
    <QuizTaker
      activityId="act1"
      title="Quiz 1"
      session={session}
      onFinished={onFinished}
      onSessionExpired={vi.fn()}
    />,
  );
  return onFinished;
}

beforeEach(() => {
  apiMock.mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

describe("QuizTaker", () => {
  it("submits the answers, then fetches the result and shows the score", async () => {
    const user = userEvent.setup();
    mockResult(hiddenResult);
    const onFinished = setup();

    await user.click(screen.getByRole("radio", { name: "Paris (question 1)" }));
    await user.click(screen.getByRole("button", { name: "Submit quiz" }));

    expect(await screen.findByText("Score: 0 / 1")).toBeVisible();
    const paths = apiMock.mock.calls.map(([path]) => path);
    expect(paths.indexOf("/quizzes/attempts/at1/submit")).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf("/quizzes/attempts/at1/result")).toBeGreaterThan(
      paths.indexOf("/quizzes/attempts/at1/submit"),
    );
    expect(apiMock).toHaveBeenCalledWith("/quizzes/attempts/at1/submit", {
      method: "POST",
      body: { answers: [{ question_id: "q1", answer: 0 }] },
    });
    expect(onFinished).toHaveBeenCalledOnce();
  });

  it("renders no correct answers when the result does not include them", async () => {
    const user = userEvent.setup();
    mockResult(hiddenResult);
    setup();

    await user.click(screen.getByRole("button", { name: "Submit quiz" }));

    expect(await screen.findByText("Your answer: Paris")).toBeVisible();
    expect(screen.queryByText(/correct answer/i)).toBeNull();
  });

  it("shows the correct answer when the result reveals it", async () => {
    const user = userEvent.setup();
    mockResult({
      ...hiddenResult,
      answers_revealed: true,
      questions: [{ ...hiddenResult.questions![0]!, correct_answer: 1, points_awarded: 0 }],
    });
    setup();

    await user.click(screen.getByRole("button", { name: "Submit quiz" }));

    expect(await screen.findByText("Correct answer: Rome")).toBeVisible();
    expect(screen.getByText("0 / 1 points")).toBeVisible();
  });

  it("falls back to a plain confirmation when the result cannot be fetched", async () => {
    const user = userEvent.setup();
    mockResult(new ApiError(500, "nope"));
    setup();

    await user.click(screen.getByRole("button", { name: "Submit quiz" }));

    expect(await screen.findByRole("heading", { name: "Quiz submitted" })).toBeVisible();
  });

  it("stays on the quiz and re-enables Submit when the submit request fails", async () => {
    const user = userEvent.setup();
    apiMock.mockRejectedValue(new ApiError(500, "Server error"));
    const onFinished = setup();

    await user.click(screen.getByRole("button", { name: "Submit quiz" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Submit quiz" })).toBeEnabled());
    expect(onFinished).not.toHaveBeenCalled();
  });
});
