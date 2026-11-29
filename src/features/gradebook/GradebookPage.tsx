import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Download, Plus, Trash2 } from "lucide-react";
import { api, ApiError, errorMessage } from "../../app/api";
import { toast } from "../../components/ui/Toast";
import { academicDate } from "../learning/academic";
import { FeedStatus } from "../learning/FeedStatus";
import type { InstructorCourse } from "../learning/types";
import { useLearning } from "../learning/useLearning";

type Category = {
  id: string;
  name: string;
  weight_percent: string;
  position: number;
  activity_count: number;
};
type GradebookActivity = {
  id: string;
  title: string;
  kind: string;
  max_points: string;
  category_id: string | null;
  status: string;
  due_date: string | null;
};
type GradebookStudent = {
  id: string;
  name: string;
  grades: Record<
    string,
    { score: string | null; submission_status: string | null; graded_at: string | null }
  >;
  categories: {
    category_id: string;
    name: string;
    weight_percent: string;
    percent: string | null;
  }[];
  course_percent: string | null;
  rounded_percent: string | null;
  grade_point: string | null;
  grade_label: string | null;
};
type GradebookData = {
  course: { id: string; code: string; title: string };
  categories: Category[];
  activities: GradebookActivity[];
  students: GradebookStudent[];
  warnings: string[];
};
type HistoryEntry = {
  activity_title: string;
  student_name: string;
  changed_by_name: string | null;
  old_grade: string | null;
  new_grade: string | null;
  changed_at: string;
};

const percent = (value: string | null | undefined) =>
  value === null || value === undefined ? "—" : `${value}%`;

export function GradebookPage({
  readOnly = false,
  onSessionExpired,
}: {
  readOnly?: boolean;
  onSessionExpired: () => void;
}) {
  const list = useLearning<{ courses: InstructorCourse[] }>("/learning/", onSessionExpired);
  const [chosen, setChosen] = useState("");
  const courses = list.data?.courses ?? [];
  const courseId = chosen || courses[0]?.id || "";
  const book = useLearning<GradebookData>(
    courseId ? `/gradebook/courses/${courseId}` : null,
    onSessionExpired,
  );
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<{ student: string; rows: HistoryEntry[] }>();
  const [busy, setBusy] = useState(false);

  async function exportCsv() {
    setBusy(true);
    try {
      const response = await fetch(`/api/gradebook/courses/${courseId}/export.csv`, {
        credentials: "same-origin",
      });
      if (response.status === 401) return onSessionExpired();
      if (!response.ok) throw new ApiError(response.status, "The export could not be created.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `gradebook-${book.data?.course.code ?? courseId}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast("Gradebook exported.");
    } catch (failure) {
      toast(errorMessage(failure), "error");
    } finally {
      setBusy(false);
    }
  }

  async function showHistory(student: GradebookStudent) {
    try {
      const result = await api<{ history: HistoryEntry[] }>(
        `/gradebook/courses/${courseId}/history?student_id=${encodeURIComponent(student.id)}`,
      );
      setHistory({ student: student.name, rows: result.history });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    }
  }

  if (!list.data) return <FeedStatus error={list.error} refresh={list.refresh} />;
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">ASSESSMENT</span>
          <h1>Gradebook</h1>
          <p>Review and edit scores across all activities in a course.</p>
        </div>
      </div>
      {!courses.length ? (
        <section className="card learning-panel">
          <p>You have no assigned courses yet.</p>
        </section>
      ) : (
        <>
          <section className="card learning-panel gradebook-toolbar">
            <label className="learning-field">
              Course
              <select
                aria-label="Course"
                value={courseId}
                onChange={(event) => {
                  setChosen(event.target.value);
                  setEditing(false);
                  setHistory(undefined);
                }}
              >
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.course_code} · {course.course_name}
                  </option>
                ))}
              </select>
            </label>
            <div className="learning-actions">
              {!readOnly && (
                <button
                  className="btn secondary small"
                  disabled={!book.data}
                  onClick={() => setEditing(!editing)}
                >
                  Manage categories
                </button>
              )}
              <button
                className="btn tertiary small"
                disabled={!book.data || busy}
                onClick={() => void exportCsv()}
              >
                <Download size={15} /> {busy ? "Exporting…" : "Export CSV"}
              </button>
              <button className="text-btn" onClick={book.refresh}>
                Refresh
              </button>
            </div>
          </section>
          {!book.data ? (
            <FeedStatus error={book.error} refresh={book.refresh} />
          ) : (
            <>
              {book.data.warnings.length > 0 && (
                <div className="gradebook-warning" role="alert">
                  <strong>Check your setup</strong>
                  <ul>
                    {book.data.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
              {editing && !readOnly && (
                <CategoryEditor
                  key={book.data.categories.map((item) => `${item.id}:${item.name}`).join("|")}
                  courseId={courseId}
                  categories={book.data.categories}
                  onSaved={() => {
                    toast("Categories saved.");
                    setEditing(false);
                    book.refresh();
                  }}
                  onSessionExpired={onSessionExpired}
                />
              )}
              <GradeGrid
                data={book.data}
                courseId={courseId}
                readOnly={readOnly}
                onSaved={book.refresh}
                onHistory={(student) => void showHistory(student)}
                onSessionExpired={onSessionExpired}
              />
              {history && (
                <section className="card learning-panel" aria-label="Grade history">
                  <div className="section-head">
                    <h2>Grade history · {history.student}</h2>
                    <button className="text-btn" onClick={() => setHistory(undefined)}>
                      Close history
                    </button>
                  </div>
                  {!history.rows.length && <p>No grade changes have been recorded.</p>}
                  {history.rows.map((row, index) => (
                    <p className="learning-row" key={`${row.changed_at}:${index}`}>
                      <span>
                        {row.activity_title}: {row.old_grade ?? "none"} → {row.new_grade ?? "none"}{" "}
                        by {row.changed_by_name ?? "unknown"} · {academicDate(row.changed_at)}
                      </span>
                    </p>
                  ))}
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function GradeGrid({
  data,
  courseId,
  readOnly,
  onSaved,
  onHistory,
  onSessionExpired,
}: {
  data: GradebookData;
  courseId: string;
  readOnly: boolean;
  onSaved: () => void;
  onHistory: (student: GradebookStudent) => void;
  onSessionExpired: () => void;
}) {
  const { students, activities, categories } = data;
  return (
    <section className="card learning-panel">
      <div className="gradebook-scroll">
        <table className="gradebook-table">
          <caption className="sr-only">
            Scores for {data.course.code} {data.course.title}
          </caption>
          <thead>
            <tr>
              <th scope="col">Student</th>
              {activities.map((activity) => (
                <th scope="col" key={activity.id}>
                  {activity.title}
                  <small>
                    {activity.max_points} pts
                    {activity.kind === "quiz" ? " · quiz" : ""}
                  </small>
                </th>
              ))}
              {categories.map((category) => (
                <th scope="col" key={category.id}>
                  {category.name}
                  <small>{category.weight_percent}%</small>
                </th>
              ))}
              <th scope="col">Course %</th>
              <th scope="col">PUP grade</th>
              <th scope="col">History</th>
            </tr>
          </thead>
          <tbody>
            {students.map((student) => (
              <tr key={student.id}>
                <th scope="row">{student.name}</th>
                {activities.map((activity) => {
                  const cell = student.grades[activity.id];
                  return (
                    <td key={activity.id}>
                      <ScoreCell
                        key={`${cell?.score ?? ""}`}
                        student={student}
                        activity={activity}
                        score={cell?.score ?? null}
                        submissionStatus={cell?.submission_status ?? null}
                        readOnly={readOnly}
                        courseId={courseId}
                        onSaved={onSaved}
                        onSessionExpired={onSessionExpired}
                      />
                    </td>
                  );
                })}
                {categories.map((category) => (
                  <td key={category.id}>
                    {percent(
                      student.categories.find((entry) => entry.category_id === category.id)
                        ?.percent,
                    )}
                  </td>
                ))}
                <td>{percent(student.rounded_percent ?? student.course_percent)}</td>
                <td>
                  {student.grade_point
                    ? `${student.grade_point}${student.grade_label ? ` · ${student.grade_label}` : ""}`
                    : "No grade yet"}
                </td>
                <td>
                  <button
                    className="btn tertiary small"
                    aria-label={`History for ${student.name}`}
                    onClick={() => onHistory(student)}
                  >
                    History
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!students.length && <p>No students are enrolled in this course.</p>}
      {!activities.length && <p>No activities have been created for this course.</p>}
    </section>
  );
}

function ScoreCell({
  student,
  activity,
  score,
  submissionStatus,
  readOnly,
  courseId,
  onSaved,
  onSessionExpired,
}: {
  student: GradebookStudent;
  activity: GradebookActivity;
  score: string | null;
  submissionStatus: string | null;
  readOnly: boolean;
  courseId: string;
  onSaved: () => void;
  onSessionExpired: () => void;
}) {
  const [value, setValue] = useState(score ?? "");
  const [saving, setSaving] = useState(false);
  const label = `Score for ${student.name} on ${activity.title}`;
  async function save() {
    const text = value.trim();
    if (text === (score ?? "")) return;
    const parsed = text === "" ? null : Number(text);
    if (
      parsed !== null &&
      (!Number.isFinite(parsed) || parsed < 0 || parsed > Number(activity.max_points))
    ) {
      toast(`Enter a score between 0 and ${activity.max_points}.`, "error");
      setValue(score ?? "");
      return;
    }
    setSaving(true);
    try {
      await api(`/gradebook/courses/${courseId}/grades`, {
        method: "PUT",
        body: { student_id: student.id, activity_id: activity.id, score: parsed },
      });
      toast("Score saved.");
      onSaved();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else {
        toast(errorMessage(failure), "error");
        setValue(score ?? "");
      }
    } finally {
      setSaving(false);
    }
  }
  if (readOnly)
    return (
      <span>
        {score ?? "—"} / {activity.max_points}
      </span>
    );
  return (
    <div className="gradebook-cell">
      <input
        type="number"
        min={0}
        max={Number(activity.max_points)}
        step="0.01"
        aria-label={label}
        value={value}
        disabled={saving}
        placeholder={submissionStatus ?? "—"}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <span>/ {activity.max_points}</span>
    </div>
  );
}

function CategoryEditor({
  courseId,
  categories,
  onSaved,
  onSessionExpired,
}: {
  courseId: string;
  categories: Category[];
  onSaved: () => void;
  onSessionExpired: () => void;
}) {
  const [rows, setRows] = useState(
    categories.map((item) => ({
      id: item.id as string | undefined,
      name: item.name,
      weight: item.weight_percent,
    })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const total = rows.reduce((sum, row) => sum + (Number(row.weight) || 0), 0);
  const rounded = Math.round(total * 100) / 100;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(`/gradebook/courses/${courseId}/categories`, {
        method: "PUT",
        body: {
          categories: rows.map((row) => ({
            ...(row.id ? { id: row.id } : {}),
            name: row.name.trim(),
            weight_percent: Number(row.weight),
          })),
        },
      });
      onSaved();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else {
        setError(errorMessage(failure));
        toast(errorMessage(failure), "error");
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="card learning-panel">
      <h2>Grade categories</h2>
      <form className="gradebook-categories" onSubmit={submit}>
        {rows.map((row, index) => (
          <div className="gradebook-category-row" key={row.id ?? `new-${index}`}>
            <label>
              Category name
              <input
                aria-label="Category name"
                required
                maxLength={60}
                value={row.name}
                onChange={(event) =>
                  setRows(
                    rows.map((item, i) =>
                      i === index ? { ...item, name: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <label>
              Weight (%)
              <input
                aria-label="Weight (%)"
                type="number"
                min={0}
                max={100}
                step="0.01"
                required
                value={row.weight}
                onChange={(event) =>
                  setRows(
                    rows.map((item, i) =>
                      i === index ? { ...item, weight: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <button
              type="button"
              className="btn tertiary small"
              aria-label={`Remove category ${row.name || index + 1}`}
              disabled={rows.length <= 1}
              onClick={() => setRows(rows.filter((_, i) => i !== index))}
            >
              <Trash2 size={15} /> Remove
            </button>
          </div>
        ))}
        <p className={rounded === 100 ? "" : "gradebook-total-bad"} role="status">
          Total: {rounded}% {rounded === 100 ? "" : "(weights must total exactly 100%)"}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="learning-actions">
          <button
            type="button"
            className="btn secondary small"
            disabled={rows.length >= 10}
            onClick={() => setRows([...rows, { id: undefined, name: "", weight: "0" }])}
          >
            <Plus size={15} /> Add category
          </button>
          <button className="btn primary small" disabled={saving || rounded !== 100}>
            {saving ? "Saving…" : "Save categories"}
          </button>
        </div>
      </form>
    </section>
  );
}
