import { useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Role } from "../../app/api";
import { useCourseOptions } from "../courses/useCourseOptions";

type ActivityStat = {
  id: string;
  title: string;
  kind: string;
  due_date: string | null;
  max_points: number | string | null;
  submitted: number | string;
  submission_rate: string | null;
  graded: number | string;
  average_score: string | null;
  average_percent: string | null;
  missing: number | string;
  late: number | string;
};
type Analytics = {
  course: { id: string; course_code?: string; course_name?: string };
  enrolled: number | string;
  activities: ActivityStat[];
};

/** Rates from the API are already 0-100 numeric strings. */
const pct = (value: string | null) => (value === null ? "—" : `${Number(value)}%`);

export function AnalyticsPage({
  role,
  onSessionExpired,
}: {
  role: Role;
  onSessionExpired: () => void;
}) {
  const { courses, error: courseError, retry } = useCourseOptions(role, onSessionExpired);
  const [courseId, setCourseId] = useState("");
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const selected = courseId || courses?.[0]?.id || "";

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    api<Analytics>(`/analytics/courses/${selected}`, { signal: controller.signal })
      .then((result) => {
        setData(result);
        setError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [selected, tick, onSessionExpired]);

  const heading = (
    <div className="page-heading">
      <div>
        <span className="eyebrow">INSIGHTS</span>
        <h1>Course Analytics</h1>
        <p>Submission and grading progress for each activity.</p>
      </div>
    </div>
  );
  if (!courses) {
    return (
      <div className="page">
        {heading}
        {courseError ? (
          <div className="card learning-state" role="alert">
            <p>{courseError}</p>
            <button className="btn secondary" onClick={retry}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status">Loading courses…</p>
        )}
      </div>
    );
  }
  if (!courses.length) {
    return (
      <div className="page">
        {heading}
        <div className="card learning-state">
          <p>There are no courses to analyze yet.</p>
        </div>
      </div>
    );
  }
  const shown = data && data.course.id === selected ? data : null;
  return (
    <div className="page">
      {heading}
      <section className="card learning-form platform-form">
        <div className="platform-controls">
          <label>
            Course
            <select
              aria-label="Course"
              value={selected}
              onChange={(event) => {
                setData(null);
                setError("");
                setCourseId(event.target.value);
              }}
            >
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code} · {course.name}
                </option>
              ))}
            </select>
          </label>
          {shown && <p className="platform-counts">{Number(shown.enrolled)} students enrolled</p>}
        </div>
        {error && (
          <div role="alert">
            <p>{error}</p>
            <button className="btn secondary" onClick={() => setTick((value) => value + 1)}>
              Try again
            </button>
          </div>
        )}
        {!shown ? (
          !error && <p role="status">Loading analytics…</p>
        ) : !shown.activities.length ? (
          <p>This course has no activities yet.</p>
        ) : (
          <div className="platform-table-wrap">
            <table className="platform-table">
              <caption className="sr-only">Activity analytics</caption>
              <thead>
                <tr>
                  <th scope="col">Activity</th>
                  <th scope="col">Submitted</th>
                  <th scope="col">Submission rate</th>
                  <th scope="col">Graded</th>
                  <th scope="col">Average score</th>
                  <th scope="col">Missing</th>
                  <th scope="col">Late</th>
                </tr>
              </thead>
              <tbody>
                {shown.activities.map((activity) => {
                  const rate =
                    activity.submission_rate === null ? 0 : Number(activity.submission_rate);
                  return (
                    <tr key={activity.id}>
                      <th scope="row">
                        {activity.title}
                        <small>{activity.kind}</small>
                      </th>
                      <td>
                        {Number(activity.submitted)} / {Number(shown.enrolled)}
                      </td>
                      <td>
                        <div className="platform-bar-cell">
                          <div
                            className="platform-bar"
                            role="img"
                            aria-label={`Submission rate ${pct(activity.submission_rate)}`}
                          >
                            <span style={{ width: `${Math.min(100, Math.max(0, rate))}%` }} />
                          </div>
                          <span>{pct(activity.submission_rate)}</span>
                        </div>
                      </td>
                      <td>{Number(activity.graded)}</td>
                      <td>
                        {activity.average_score === null
                          ? "—"
                          : `${Number(activity.average_score)}${
                              activity.max_points ? ` / ${Number(activity.max_points)}` : ""
                            } (${pct(activity.average_percent)})`}
                      </td>
                      <td>{Number(activity.missing)}</td>
                      <td>{Number(activity.late)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
