import { useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "../../app/api";
import { toast } from "../../components/ui/Toast";
import "./quizzes.css";
import { QuizTaker } from "./QuizTaker";
import { num, type AttemptStart, type QuizOverview } from "./types";

const formatDate = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })
    : "—";

/** Student view of a quiz activity: status, past attempts and the quiz taker. */
export function QuizPanel({
  activityId,
  onChanged,
  onSessionExpired,
}: {
  activityId: string;
  onChanged?: () => void;
  onSessionExpired: () => void;
}) {
  const [overview, setOverview] = useState<QuizOverview | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [session, setSession] = useState<AttemptStart | null>(null);
  const [done, setDone] = useState(false);
  const [starting, setStarting] = useState(false);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    api<QuizOverview>(`/quizzes/${activityId}`, { signal: controller.signal })
      .then((next) => {
        setOverview(next);
        setError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [activityId, tick, onSessionExpired]);

  async function start() {
    setStarting(true);
    try {
      setSession(
        await api<AttemptStart>(`/quizzes/${activityId}/attempts`, { method: "POST", body: {} }),
      );
      setDone(false);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
      reload();
    } finally {
      setStarting(false);
    }
  }

  if (!overview) {
    return error ? (
      <div className="learning-state" role="alert">
        <p>{error}</p>
        <button className="btn secondary" onClick={reload}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Loading quiz…</p>
    );
  }

  const { activity } = overview;
  if (session) {
    return (
      <div className="quiz-panel">
        <QuizTaker
          key={session.attempt.id}
          activityId={activityId}
          title={activity.title}
          session={session}
          onFinished={() => {
            setDone(true);
            reload();
            onChanged?.();
          }}
          onSessionExpired={onSessionExpired}
        />
        {done && (
          <button className="btn tertiary" onClick={() => setSession(null)}>
            Back to quiz details
          </button>
        )}
      </div>
    );
  }

  const resume = overview.open_attempt_id !== null;
  return (
    <div className="quiz-panel learning-form">
      <h3>Quiz</h3>
      <p>
        {activity.time_limit_minutes
          ? `Time limit: ${activity.time_limit_minutes} minutes`
          : "No time limit"}{" "}
        · {num(overview.total_points)} points
      </p>
      <p>
        Attempts: {overview.attempts.length} used
        {overview.attempts_remaining !== null && `, ${overview.attempts_remaining} remaining`}
      </p>
      <p>Closes: {formatDate(overview.closes_at ?? activity.due_date)}</p>
      {overview.grade !== null && (
        <p>
          <strong>
            Grade: {num(overview.grade)}/{num(activity.max_points)}
          </strong>
        </p>
      )}
      {overview.attempts.length > 0 ? (
        <ul className="quiz-panel-list">
          {overview.attempts.map((attempt) => (
            <li key={attempt.id}>
              Attempt {attempt.attempt_no} ·{" "}
              {attempt.submitted_at
                ? attempt.needs_review || attempt.score === null
                  ? "Awaiting review"
                  : `Score ${num(attempt.score)}`
                : "In progress"}{" "}
              · {formatDate(attempt.submitted_at ?? attempt.started_at)}
            </li>
          ))}
        </ul>
      ) : (
        <p>You have not attempted this quiz yet.</p>
      )}
      {overview.can_start || resume ? (
        <button className="btn primary" disabled={starting} onClick={() => void start()}>
          {resume ? "Resume quiz" : "Start quiz"}
        </button>
      ) : (
        <p>
          {overview.attempts_remaining === 0
            ? "You have used all attempts."
            : "This quiz is closed."}
        </p>
      )}
    </div>
  );
}
