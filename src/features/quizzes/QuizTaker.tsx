import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, errorMessage } from "../../app/api";
import { toast } from "../../components/ui/Toast";
import "./quizzes.css";
import {
  num,
  type AttemptStart,
  type QuizAnswer,
  type QuizResult,
  type TakerQuestion,
  type ResultResponse,
  toQuizResult,
} from "./types";

type SaveState = "idle" | "saving" | "saved" | "error";

const pad = (value: number) => String(value).padStart(2, "0");
function clock(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return `${hours ? `${hours}:` : ""}${pad(minutes)}:${pad(total % 60)}`;
}

function describeAnswer(question: TakerQuestion, value: unknown) {
  if (value === null || value === undefined || value === "") return "No answer";
  if (question.kind === "multiple_choice" && typeof value === "number")
    return question.choices?.[value] ?? `Choice ${value + 1}`;
  if (typeof value === "boolean") return value ? "True" : "False";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

export function QuizTaker({
  activityId,
  title,
  session,
  onFinished,
  onSessionExpired,
}: {
  activityId: string;
  title: string;
  session: AttemptStart;
  onFinished: () => void;
  onSessionExpired: () => void;
}) {
  const { attempt } = session;
  const questions = [...session.questions].sort((a, b) => a.position - b.position);
  const [answers, setAnswers] = useState<Record<string, QuizAnswer>>(
    () => session.saved_answers as Record<string, QuizAnswer>,
  );
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [result, setResult] = useState<QuizResult | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const answersRef = useRef(answers);
  const dirty = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);
  const finished = useRef(false);
  const deadline = attempt.deadline ? Date.parse(attempt.deadline) : null;
  const remaining = deadline === null ? null : deadline - now;

  const expired = useCallback(
    (failure: unknown) => {
      if (failure instanceof ApiError && failure.status === 401) {
        onSessionExpired();
        return true;
      }
      return false;
    },
    [onSessionExpired],
  );

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (finished.current || !dirty.current.size) return;
    const ids = [...dirty.current];
    dirty.current.clear();
    setSaveState("saving");
    try {
      await api(`/quizzes/attempts/${attempt.id}/answers`, {
        method: "PUT",
        body: {
          answers: ids
            .filter((id) => answersRef.current[id] !== undefined)
            .map((id) => ({ question_id: id, answer: answersRef.current[id] })),
        },
      });
      setSaveState(dirty.current.size ? "saving" : "saved");
    } catch (failure) {
      ids.forEach((id) => dirty.current.add(id));
      if (!expired(failure)) setSaveState("error");
    }
  }, [attempt.id, expired]);

  // Retry failed autosaves (including rate limiting) after a short pause.
  useEffect(() => {
    if (saveState !== "error") return;
    const id = window.setTimeout(() => void flush(), 5000);
    return () => window.clearTimeout(id);
  }, [saveState, flush]);

  const change = useCallback(
    (question: TakerQuestion, value: QuizAnswer, immediate: boolean) => {
      const next = { ...answersRef.current, [question.id]: value };
      answersRef.current = next;
      setAnswers(next);
      dirty.current.add(question.id);
      setSaveState("idle");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), immediate ? 0 : 1500);
    },
    [flush],
  );

  const finish = useCallback(
    async (auto: boolean) => {
      if (finished.current) return;
      finished.current = true;
      window.clearTimeout(timer.current);
      setSubmitting(true);
      const path = `/quizzes/attempts/${attempt.id}`;
      try {
        let outcome: QuizResult;
        try {
          await api(`${path}/submit`, {
            method: "POST",
            body: {
              answers: Object.entries(answersRef.current).map(([question_id, answer]) => ({
                question_id,
                answer,
              })),
            },
          });
          // The submit response has no totals; the result endpoint has the full summary.
          outcome = toQuizResult(await api<ResultResponse>(`${path}/result`).catch(() => null));
        } catch (failure) {
          if (
            failure instanceof ApiError &&
            failure.status === 422 &&
            /time is up/i.test(failure.message)
          ) {
            // The server finalised the attempt with the saved answers.
            toast("Time is up. Your saved answers were submitted.");
            outcome = toQuizResult(await api<ResultResponse>(`${path}/result`).catch(() => null));
          } else throw failure;
        }
        setResult(outcome ?? null);
        if (auto) toast("Time is up. Your quiz was submitted.");
        else toast("Quiz submitted.");
        onFinished();
      } catch (failure) {
        finished.current = false;
        if (!expired(failure)) toast(errorMessage(failure), "error");
      } finally {
        setSubmitting(false);
      }
    },
    [attempt.id, expired, onFinished],
  );

  useEffect(() => {
    if (deadline === null || result !== undefined) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [deadline, result]);

  useEffect(() => {
    if (remaining !== null && remaining <= 0 && !finished.current) void finish(true);
  }, [remaining, finish]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (result !== undefined)
    return (
      <ResultView title={title} result={result} questions={questions} activityId={activityId} />
    );

  const minutesLeft = remaining === null ? null : Math.ceil(remaining / 60000);
  return (
    <form
      className="quiz-taker"
      onSubmit={(event) => {
        event.preventDefault();
        if (!window.confirm("Submit this quiz? You cannot change your answers afterwards.")) return;
        void flush().then(() => finish(false));
      }}
    >
      <div className="quiz-taker-bar">
        <div>
          <h3>{title}</h3>
          <p>Attempt {attempt.attempt_no}</p>
        </div>
        {remaining !== null && (
          <div className={remaining < 60000 ? "quiz-timer quiz-timer-low" : "quiz-timer"}>
            <span aria-hidden="true">{clock(remaining)}</span>
            <span className="sr-only" aria-live="polite" role="timer">
              {minutesLeft} minute{minutesLeft === 1 ? "" : "s"} remaining
            </span>
          </div>
        )}
        <span className="quiz-saved" role="status">
          {saveState === "saving" && "Saving…"}
          {saveState === "saved" && "Saved"}
          {saveState === "error" && "Could not save. Retrying…"}
        </span>
      </div>
      {/* change() only touches refs from event handlers, never during render. */}
      {/* eslint-disable-next-line react-hooks/refs */}
      {questions.map((question, index) => (
        <fieldset className="card quiz-question" key={question.id}>
          <legend>
            {index + 1}. {question.prompt}{" "}
            <small>
              ({num(question.points)} pt{num(question.points) === 1 ? "" : "s"})
            </small>
          </legend>
          {question.kind === "multiple_choice" &&
            question.choices?.map((choice, choiceIndex) => (
              <label className="quiz-option" key={choiceIndex}>
                <input
                  type="radio"
                  name={`q-${question.id}`}
                  aria-label={`${choice} (question ${index + 1})`}
                  checked={answers[question.id] === choiceIndex}
                  onChange={() => change(question, choiceIndex, true)}
                />
                {choice}
              </label>
            ))}
          {question.kind === "true_false" &&
            [true, false].map((value) => (
              <label className="quiz-option" key={String(value)}>
                <input
                  type="radio"
                  name={`q-${question.id}`}
                  aria-label={`${value ? "True" : "False"} (question ${index + 1})`}
                  checked={answers[question.id] === value}
                  onChange={() => change(question, value, true)}
                />
                {value ? "True" : "False"}
              </label>
            ))}
          {question.kind === "short_answer" && (
            <input
              aria-label={`Your answer (question ${index + 1})`}
              maxLength={1000}
              value={
                typeof answers[question.id] === "string" ? (answers[question.id] as string) : ""
              }
              onChange={(event) => change(question, event.target.value, false)}
            />
          )}
        </fieldset>
      ))}
      <button className="btn primary" type="submit" disabled={submitting}>
        {submitting ? "Submitting…" : "Submit quiz"}
      </button>
    </form>
  );
}

function ResultView({
  title,
  result,
  questions,
}: {
  title: string;
  result: QuizResult;
  questions: TakerQuestion[];
  activityId: string;
}) {
  if (!result) {
    return (
      <div className="card quiz-result" role="status">
        <h3>Quiz submitted</h3>
        <p>Your answers were recorded. Results will appear here once they are available.</p>
      </div>
    );
  }
  const detail = result.questions ?? [];
  const byId = new Map(questions.map((question) => [question.id, question]));
  return (
    <div className="card quiz-result" role="status">
      <h3>{title}: quiz submitted</h3>
      {result.needs_review ? <p>Some answers are awaiting your instructor&apos;s review.</p> : null}
      {result.score !== undefined && result.score !== null && (
        <p>
          <strong>
            Score: {num(result.score)}
            {result.total_points !== undefined && ` / ${num(result.total_points)}`}
          </strong>
        </p>
      )}
      {detail.map((item, index) => {
        const question = byId.get(item.id) ?? item;
        return (
          <div className="quiz-review-answer" key={item.id}>
            <strong>
              {index + 1}. {item.prompt}
            </strong>
            <p>Your answer: {describeAnswer(question, item.answer)}</p>
            {item.correct_answer !== undefined && item.correct_answer !== null && (
              <p>Correct answer: {describeAnswer(question, item.correct_answer)}</p>
            )}
            {item.points_awarded !== undefined && item.points_awarded !== null && (
              <small>
                {num(item.points_awarded)} / {num(item.points)} points
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}
