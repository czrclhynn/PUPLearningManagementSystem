import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Check, Pencil, Trash2 } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Progress } from "../../components/ui/Progress";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage, type Role } from "../../app/api";

type Task = {
  id: string;
  course_id: string | null;
  course_code: string | null;
  title: string;
  due_date: string | null;
  done: boolean;
  position: number;
  created_at: string;
  updated_at: string;
};
type Deadline = {
  activity_id: string;
  course_id: string;
  course_code: string;
  title: string;
  due_date: string;
  submitted: boolean;
};
type Feed = {
  tasks: Task[];
  deadlines: Deadline[];
  courses: { id: string; code: string; title: string }[];
};
type Filter = "Open" | "Done" | "All";
type Form = { title: string; due: string; course: string };

const emptyForm: Form = { title: "", due: "", course: "" };
const dueLabel = (value: string) =>
  new Date(value.length === 10 ? `${value}T00:00:00Z` : value).toLocaleDateString("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: value.length === 10 ? "UTC" : "Asia/Manila",
  });

export function PlannerPage({
  role,
  onOpenCourse,
  onSessionExpired,
}: {
  role: Role;
  onOpenCourse: (courseId: string) => void;
  onSessionExpired: () => void;
}) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [filter, setFilter] = useState<Filter>("Open");
  const [form, setForm] = useState<Form>(emptyForm);
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState<Form>(emptyForm);
  const [busy, setBusy] = useState(false);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    api<Feed>("/planner", { signal: controller.signal })
      .then((next) => {
        setFeed(next);
        setError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [tick, onSessionExpired]);

  async function run(path: string, method: string, body: object | undefined, success: string) {
    setBusy(true);
    try {
      await api(path, { method, body });
      toast(success);
      reload();
      return true;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const title = form.title.trim();
    if (!title) return toast("Enter a task.", "error");
    const body: Record<string, unknown> = { title };
    if (form.due) body.due_date = form.due;
    if (form.course) body.course_id = form.course;
    if (await run("/planner", "POST", body, "Task added.")) setForm(emptyForm);
  }

  async function saveEdit(event: FormEvent, task: Task) {
    event.preventDefault();
    const title = edit.title.trim();
    if (!title) return toast("Enter a task.", "error");
    const body = { title, due_date: edit.due || null, course_id: edit.course || null };
    if (await run(`/planner/${task.id}`, "PATCH", body, "Task updated.")) {
      setEditing(null);
    }
  }

  function remove(task: Task) {
    if (!window.confirm(`Delete "${task.title}"?`)) return;
    void run(`/planner/${task.id}`, "DELETE", undefined, "Task deleted.");
  }

  function move(task: Task, direction: -1 | 1, shown: Task[]) {
    if (!feed) return;
    const neighbor = shown[shown.indexOf(task) + direction];
    if (!neighbor) return;
    const ids = feed.tasks.map((entry) => entry.id);
    const a = ids.indexOf(task.id);
    const b = ids.indexOf(neighbor.id);
    [ids[a], ids[b]] = [ids[b]!, ids[a]!];
    void run("/planner/order", "PUT", { ids }, "Task order saved.");
  }

  if (!feed) {
    return (
      <div className="page">
        <Heading />
        {error ? (
          <div className="card learning-state" role="alert">
            <p>{error}</p>
            <button className="btn secondary" onClick={reload}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status">Loading your planner…</p>
        )}
      </div>
    );
  }

  const done = feed.tasks.filter((task) => task.done).length;
  const open = feed.tasks.length - done;
  const percent = feed.tasks.length ? Math.round((done / feed.tasks.length) * 100) : 0;
  const shown = feed.tasks.filter(
    (task) => filter === "All" || (filter === "Done" ? task.done : !task.done),
  );
  return (
    <div className="page">
      <Heading />
      {error && (
        <p className="admin-message" role="alert">
          {error}{" "}
          <button className="text-btn" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      <div className="planner-stats">
        <div className="card">
          <span>TASK COMPLETION</span>
          <strong className="big">
            {done} / {feed.tasks.length}
          </strong>
          <Progress value={percent} />
          <p>{open} tasks left</p>
        </div>
      </div>
      <form className="card learning-form planner-form" onSubmit={add}>
        <h2>New study task</h2>
        <label>
          Task
          <input
            aria-label="Task"
            maxLength={200}
            value={form.title}
            placeholder="e.g. Review Module 3 notes"
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
        </label>
        <label>
          Due date
          <input
            aria-label="Due date"
            type="date"
            value={form.due}
            onChange={(event) => setForm({ ...form, due: event.target.value })}
          />
        </label>
        <label>
          Course
          <select
            aria-label="Course"
            value={form.course}
            onChange={(event) => setForm({ ...form, course: event.target.value })}
          >
            <option value="">No course</option>
            {feed.courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.code} · {course.title}
              </option>
            ))}
          </select>
        </label>
        <div>
          <button className="btn primary" type="submit" disabled={busy}>
            Add task
          </button>
        </div>
      </form>
      <div className="planner-layout">
        <section className="card task-panel">
          <div className="section-head">
            <div>
              <h2>Your tasks</h2>
              <p>{open} remaining</p>
            </div>
            <div className="filter-bar">
              {(["Open", "Done", "All"] as const).map((value) => (
                <button
                  key={value}
                  className={filter === value ? "active" : ""}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
          {shown.map((task, index) =>
            editing === task.id ? (
              <form
                className="learning-form task-edit"
                key={task.id}
                onSubmit={(event) => void saveEdit(event, task)}
              >
                <label>
                  Task
                  <input
                    aria-label="Task"
                    maxLength={200}
                    value={edit.title}
                    onChange={(event) => setEdit({ ...edit, title: event.target.value })}
                  />
                </label>
                <label>
                  Due date
                  <input
                    aria-label="Due date"
                    type="date"
                    value={edit.due}
                    onChange={(event) => setEdit({ ...edit, due: event.target.value })}
                  />
                </label>
                <label>
                  Course
                  <select
                    aria-label="Course"
                    value={edit.course}
                    onChange={(event) => setEdit({ ...edit, course: event.target.value })}
                  >
                    <option value="">No course</option>
                    {feed.courses.map((course) => (
                      <option key={course.id} value={course.id}>
                        {course.code} · {course.title}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="announcement-actions">
                  <button className="btn primary small" type="submit" disabled={busy}>
                    Save task
                  </button>
                  <button
                    className="btn tertiary small"
                    type="button"
                    onClick={() => setEditing(null)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className={`task-row ${task.done ? "done" : ""}`} key={task.id}>
                <button
                  className="task-check"
                  role="checkbox"
                  aria-checked={task.done}
                  aria-label={`Mark ${task.title} done`}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      `/planner/${task.id}`,
                      "PATCH",
                      { done: !task.done },
                      task.done ? "Task reopened." : "Task completed.",
                    )
                  }
                >
                  {task.done && <Check size={15} />}
                </button>
                <div>
                  <strong>{task.title}</strong>
                  <span>
                    {task.course_code ?? "No course"}
                    {task.due_date ? ` · Due ${dueLabel(task.due_date)}` : ""}
                  </span>
                </div>
                <button
                  className="icon-btn"
                  aria-label={`Move ${task.title} up`}
                  disabled={busy || index === 0}
                  onClick={() => move(task, -1, shown)}
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  className="icon-btn"
                  aria-label={`Move ${task.title} down`}
                  disabled={busy || index === shown.length - 1}
                  onClick={() => move(task, 1, shown)}
                >
                  <ArrowDown size={16} />
                </button>
                <button
                  className="icon-btn"
                  aria-label={`Edit ${task.title}`}
                  onClick={() => {
                    setEdit({
                      title: task.title,
                      due: task.due_date ?? "",
                      course: task.course_id ?? "",
                    });
                    setEditing(task.id);
                  }}
                >
                  <Pencil size={16} />
                </button>
                <button
                  className="icon-btn"
                  aria-label={`Delete ${task.title}`}
                  disabled={busy}
                  onClick={() => remove(task)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ),
          )}
          {!shown.length && (
            <p className="learning-state">
              {feed.tasks.length
                ? `No ${filter.toLowerCase()} tasks to show.`
                : "You have no tasks yet. Add one above to start planning."}
            </p>
          )}
        </section>
        {role === "Student" && (
          <aside className="card weekly-plan">
            <div className="section-head">
              <div>
                <h2>Upcoming deadlines</h2>
                <p>From your course activities</p>
              </div>
            </div>
            {feed.deadlines.map((deadline) => (
              <button
                className="task-row deadline-row"
                key={deadline.activity_id}
                onClick={() => onOpenCourse(deadline.course_id)}
              >
                <div>
                  <strong>{deadline.title}</strong>
                  <span>
                    {deadline.course_code} · Due {dueLabel(deadline.due_date)}
                  </span>
                </div>
                {deadline.submitted && <Badge tone="green">Submitted</Badge>}
              </button>
            ))}
            {!feed.deadlines.length && <p>No upcoming deadlines.</p>}
          </aside>
        )}
      </div>
    </div>
  );
}

function Heading() {
  return (
    <div className="page-heading">
      <div>
        <span className="eyebrow">PRODUCTIVITY</span>
        <h1>Study Planner</h1>
        <p>Build a focused plan and make steady progress every day.</p>
      </div>
    </div>
  );
}
