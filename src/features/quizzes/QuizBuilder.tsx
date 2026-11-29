import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { api, ApiError, errorMessage } from "../../app/api";
import { Badge } from "../../components/ui/Badge";
import { toast } from "../../components/ui/Toast";
import "./quizzes.css";
import {
  num,
  type BuilderData,
  type BuilderQuestion,
  type QuestionKind,
  type StaffAttempt,
} from "./types";

const kindLabels: Record<QuestionKind, string> = {
  multiple_choice: "Multiple choice",
  true_false: "True/False",
  short_answer: "Short answer",
};

type Draft = {
  kind: QuestionKind;
  prompt: string;
  choices: string[];
  correct: string;
  truth: "true" | "false";
  accepted: string;
  points: string;
};

const blankDraft = (): Draft => ({
  kind: "multiple_choice",
  prompt: "",
  choices: ["", ""],
  correct: "0",
  truth: "true",
  accepted: "",
  points: "1",
});

function toDraft(question: BuilderQuestion): Draft {
  return {
    kind: question.kind,
    prompt: question.prompt,
    choices: question.choices?.length ? [...question.choices] : ["", ""],
    correct: typeof question.answer === "number" ? String(question.answer) : "0",
    truth: question.answer === false ? "false" : "true",
    accepted: Array.isArray(question.answer) ? question.answer.join("\n") : "",
    points: String(num(question.points)),
  };
}

/** Quiz question builder and attempts review, shown in a modal for one quiz activity. */
export function QuizBuilder({
  activityId,
  title,
  mode,
  onClose,
  onSessionExpired,
}: {
  activityId: string;
  title: string;
  mode: "questions" | "attempts";
  onClose: () => void;
  onSessionExpired: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="admin-dialog card quiz-dialog"
      aria-labelledby="quiz-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="compose-modal">
        <div className="section-head">
          <h2 id="quiz-dialog-title">
            {mode === "questions" ? "Quiz questions" : "Quiz attempts"} · {title}
          </h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {mode === "questions" ? (
          <Questions activityId={activityId} onSessionExpired={onSessionExpired} />
        ) : (
          <Attempts activityId={activityId} onSessionExpired={onSessionExpired} />
        )}
      </div>
    </dialog>
  );
}

function Questions({
  activityId,
  onSessionExpired,
}: {
  activityId: string;
  onSessionExpired: () => void;
}) {
  const [data, setData] = useState<BuilderData | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(blankDraft);
  const [busy, setBusy] = useState(false);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    api<BuilderData>(`/quizzes/${activityId}/questions`, { signal: controller.signal })
      .then((next) => {
        setData(next);
        setError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [activityId, tick, onSessionExpired]);

  const fail = useCallback(
    (failure: unknown) => {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    },
    [onSessionExpired],
  );

  if (!data) {
    return error ? (
      <div className="learning-state" role="alert">
        <p>{error}</p>
        <button className="btn secondary" onClick={reload}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Loading questions…</p>
    );
  }

  const locked = data.has_attempts;
  const maxPoints = num(data.activity.max_points);
  const total = num(data.total_points);
  const base = `/quizzes/${activityId}/questions`;

  function buildBody() {
    const prompt = draft.prompt.trim();
    const points = Number(draft.points);
    if (!prompt) return "Enter the question text.";
    if (!Number.isFinite(points) || points <= 0) return "Points must be greater than zero.";
    const body: Record<string, unknown> = { prompt, points };
    if (draft.kind === "multiple_choice") {
      const choices = draft.choices.map((choice) => choice.trim());
      if (choices.length < 2 || choices.some((choice) => !choice))
        return "Provide at least two choices and fill in every choice.";
      body.choices = choices;
      body.answer = Number(draft.correct);
    } else if (draft.kind === "true_false") {
      body.answer = draft.truth === "true";
    } else {
      const accepted = draft.accepted
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      body.answer = accepted.length ? accepted : null;
    }
    return body;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = buildBody();
    if (typeof body === "string") return toast(body, "error");
    setBusy(true);
    try {
      if (editingId) {
        // The question type cannot be changed once created.
        await api(`${base}/${editingId}`, { method: "PATCH", body });
        toast("Question saved.");
      } else {
        await api(base, { method: "POST", body: { kind: draft.kind, ...body } });
        toast("Question added.");
      }
      setEditingId(null);
      setDraft(blankDraft());
      reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(question: BuilderQuestion) {
    const status = question.status === "Active" ? "Inactive" : "Active";
    setBusy(true);
    try {
      await api(`${base}/${question.id}`, { method: "PATCH", body: { status } });
      toast(status === "Active" ? "Question reactivated." : "Question deactivated.");
      reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function move(index: number, delta: number) {
    if (!data) return;
    const ids = data.questions.map((question) => question.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    setBusy(true);
    try {
      await api(`${base}/order`, { method: "PUT", body: { ids } });
      toast("Question order saved.");
      reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  const setChoice = (index: number, value: string) =>
    setDraft({ ...draft, choices: draft.choices.map((c, i) => (i === index ? value : c)) });
  function removeChoice(index: number) {
    const correct = Number(draft.correct);
    const next = correct === index ? 0 : correct > index ? correct - 1 : correct;
    setDraft({
      ...draft,
      choices: draft.choices.filter((_, i) => i !== index),
      correct: String(next),
    });
  }

  return (
    <div className="quiz-builder">
      <p
        className={total === maxPoints ? "quiz-total" : "quiz-total quiz-total-warn"}
        role="status"
      >
        Active questions total {total} points; the activity is worth {maxPoints} points. Quiz scores
        are scaled to the activity points when graded.
      </p>
      {locked && (
        <p className="admin-message" role="note">
          Students have already started this quiz, so questions are read-only. You can still
          deactivate or reactivate a question.
        </p>
      )}
      <ol className="quiz-question-list">
        {data.questions.map((question, index) => (
          <li className="learning-row" key={question.id}>
            <div>
              <strong>
                {index + 1}. {question.prompt}
              </strong>
              <p>
                {kindLabels[question.kind]} · {num(question.points)} pt
                {num(question.points) === 1 ? "" : "s"}
                {question.kind === "short_answer" &&
                  question.answer === null &&
                  " · manual grading"}
              </p>
            </div>
            <Badge tone={question.status === "Active" ? "submitted" : "neutral"}>
              {question.status}
            </Badge>
            <div className="learning-actions">
              <button
                className="btn tertiary small"
                disabled={busy || index === 0}
                aria-label={`Move up: ${question.prompt}`}
                onClick={() => void move(index, -1)}
              >
                Move up
              </button>
              <button
                className="btn tertiary small"
                disabled={busy || index === data.questions.length - 1}
                aria-label={`Move down: ${question.prompt}`}
                onClick={() => void move(index, 1)}
              >
                Move down
              </button>
              {!locked && (
                <button
                  className="btn tertiary small"
                  disabled={busy}
                  aria-label={`Edit: ${question.prompt}`}
                  onClick={() => {
                    setEditingId(question.id);
                    setDraft(toDraft(question));
                  }}
                >
                  Edit
                </button>
              )}
              <button
                className="btn secondary small"
                disabled={busy}
                aria-label={`${question.status === "Active" ? "Deactivate" : "Reactivate"}: ${question.prompt}`}
                onClick={() => void setStatus(question)}
              >
                {question.status === "Active" ? "Deactivate" : "Reactivate"}
              </button>
            </div>
          </li>
        ))}
      </ol>
      {!data.questions.length && <p>No questions yet. Add the first question below.</p>}
      {!locked && (
        <form className="learning-form quiz-form" onSubmit={(event) => void save(event)}>
          <h3>{editingId ? "Edit question" : "New question"}</h3>
          <label>
            Question type
            <select
              aria-label="Question type"
              value={draft.kind}
              disabled={!!editingId}
              onChange={(event) => setDraft({ ...draft, kind: event.target.value as QuestionKind })}
            >
              {Object.entries(kindLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Question
            <textarea
              aria-label="Question"
              rows={3}
              maxLength={2000}
              value={draft.prompt}
              onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
            />
          </label>
          {draft.kind === "multiple_choice" && (
            <fieldset className="quiz-choices">
              <legend>Correct answer</legend>
              {draft.choices.map((choice, index) => (
                <div className="quiz-choice" key={index}>
                  <input
                    type="radio"
                    name="correct-choice"
                    aria-label={`Correct answer: Choice ${index + 1}`}
                    checked={draft.correct === String(index)}
                    onChange={() => setDraft({ ...draft, correct: String(index) })}
                  />
                  <input
                    aria-label={`Choice ${index + 1}`}
                    placeholder={`Choice ${index + 1}`}
                    maxLength={500}
                    value={choice}
                    onChange={(event) => setChoice(index, event.target.value)}
                  />
                  <button
                    type="button"
                    className="btn tertiary small"
                    aria-label={`Remove choice ${index + 1}`}
                    disabled={draft.choices.length <= 2}
                    onClick={() => removeChoice(index)}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn tertiary small"
                disabled={draft.choices.length >= 10}
                onClick={() => setDraft({ ...draft, choices: [...draft.choices, ""] })}
              >
                Add choice
              </button>
            </fieldset>
          )}
          {draft.kind === "true_false" && (
            <fieldset className="quiz-choices">
              <legend>Correct answer</legend>
              {(["true", "false"] as const).map((value) => (
                <label className="quiz-option" key={value}>
                  <input
                    type="radio"
                    name="correct-tf"
                    aria-label={value === "true" ? "True" : "False"}
                    checked={draft.truth === value}
                    onChange={() => setDraft({ ...draft, truth: value })}
                  />
                  {value === "true" ? "True" : "False"}
                </label>
              ))}
            </fieldset>
          )}
          {draft.kind === "short_answer" && (
            <label>
              Accepted answers
              <textarea
                aria-label="Accepted answers"
                rows={3}
                value={draft.accepted}
                placeholder="One accepted answer per line. Leave empty to grade manually."
                onChange={(event) => setDraft({ ...draft, accepted: event.target.value })}
              />
              <small>One per line. Leave empty to grade this question manually.</small>
            </label>
          )}
          <label>
            Points
            <input
              aria-label="Points"
              type="number"
              min={0.01}
              step="any"
              value={draft.points}
              onChange={(event) => setDraft({ ...draft, points: event.target.value })}
            />
          </label>
          <div className="learning-actions">
            <button className="btn primary small" type="submit" disabled={busy}>
              {editingId ? "Save question" : "Add question"}
            </button>
            {editingId && (
              <button
                className="btn tertiary small"
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setDraft(blankDraft());
                }}
              >
                Cancel edit
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

const formatDate = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })
    : "—";

function Attempts({
  activityId,
  onSessionExpired,
}: {
  activityId: string;
  onSessionExpired: () => void;
}) {
  const [attempts, setAttempts] = useState<StaffAttempt[] | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    api<StaffAttempt[] | { attempts: StaffAttempt[] }>(`/quizzes/${activityId}/attempts`, {
      signal: controller.signal,
    })
      .then((next) => {
        setAttempts(Array.isArray(next) ? next : next.attempts);
        setError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [activityId, tick, onSessionExpired]);

  if (!attempts) {
    return error ? (
      <div className="learning-state" role="alert">
        <p>{error}</p>
        <button className="btn secondary" onClick={reload}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Loading attempts…</p>
    );
  }
  if (!attempts.length) return <p>No students have attempted this quiz yet.</p>;
  return (
    <div className="quiz-attempts">
      {attempts.map((attempt) => (
        <AttemptReview
          key={attempt.id}
          attempt={attempt}
          onSaved={reload}
          onSessionExpired={onSessionExpired}
        />
      ))}
    </div>
  );
}

function AttemptReview({
  attempt,
  onSaved,
  onSessionExpired,
}: {
  attempt: StaffAttempt;
  onSaved: () => void;
  onSessionExpired: () => void;
}) {
  const [points, setPoints] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      attempt.answers.map((answer) => [
        answer.question_id,
        answer.points_awarded === null ? "" : String(num(answer.points_awarded)),
      ]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const pending = attempt.needs_review
    ? attempt.answers.filter((answer) => answer.kind === "short_answer")
    : [];

  async function save(event: FormEvent) {
    event.preventDefault();
    const answers: { question_id: string; points_awarded: number }[] = [];
    for (const answer of pending) {
      const value = Number(points[answer.question_id] ?? "");
      if (points[answer.question_id] === "" || !Number.isFinite(value) || value < 0)
        return toast("Enter points for every short answer.", "error");
      if (value > num(answer.max_points))
        return toast(`Points cannot exceed ${num(answer.max_points)}.`, "error");
      answers.push({ question_id: answer.question_id, points_awarded: value });
    }
    setBusy(true);
    try {
      await api(`/quizzes/attempts/${attempt.id}/review`, { method: "PUT", body: { answers } });
      toast("Review saved.");
      onSaved();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="learning-review">
      <summary>
        <strong>{attempt.student_name}</strong> · Attempt {attempt.attempt_no} ·{" "}
        {attempt.submitted_at ? `Submitted ${formatDate(attempt.submitted_at)}` : "In progress"}
        {attempt.auto_score !== null && ` · Auto score ${num(attempt.auto_score)}`}
        {attempt.needs_review && " · Needs review"}
      </summary>
      <form className="learning-form" onSubmit={(event) => void save(event)}>
        {attempt.answers.map((answer) => (
          <div className="quiz-review-answer" key={answer.question_id}>
            <strong>{answer.prompt}</strong>
            <p className="learning-text">
              {answer.answer === null || answer.answer === undefined || answer.answer === ""
                ? "No answer"
                : typeof answer.answer === "number" && answer.kind === "multiple_choice"
                  ? `Choice ${answer.answer + 1}`
                  : typeof answer.answer === "boolean"
                    ? answer.answer
                      ? "True"
                      : "False"
                    : String(answer.answer)}
            </p>
            {attempt.needs_review && answer.kind === "short_answer" ? (
              <label>
                Points
                <input
                  type="number"
                  min={0}
                  max={num(answer.max_points)}
                  step="any"
                  aria-label={`Points for ${answer.prompt}`}
                  value={points[answer.question_id] ?? ""}
                  onChange={(event) =>
                    setPoints({ ...points, [answer.question_id]: event.target.value })
                  }
                />
                <small>of {num(answer.max_points)}</small>
              </label>
            ) : (
              <small>
                {num(answer.points_awarded)} / {num(answer.max_points)} points
              </small>
            )}
          </div>
        ))}
        {pending.length > 0 && (
          <div>
            <button className="btn primary small" type="submit" disabled={busy}>
              Save review
            </button>
          </div>
        )}
      </form>
    </details>
  );
}
