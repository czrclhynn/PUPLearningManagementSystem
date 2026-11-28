import { useEffect, useState, type FormEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage } from "../../app/api";
import { academicDate } from "../learning/academic";

export type CalendarItem = {
  id: string;
  source: "activity" | "personal";
  kind: "deadline" | "study" | "reminder" | "personal";
  title: string;
  starts_at: string;
  ends_at: string | null;
  notes: string | null;
  course_id: string | null;
  course_code: string | null;
  activity_id: string | null;
  submitted: boolean | null;
};
type CalendarFeed = {
  items: CalendarItem[];
  courses: { id: string; code: string; title: string }[];
};
type View = "Month" | "Week" | "Agenda";
type EventKind = "study" | "reminder" | "personal";
type Draft = {
  id: string | null;
  title: string;
  starts: string;
  ends: string;
  kind: EventKind;
  course: string;
  notes: string;
};

const DAY = 86_400_000;
const MANILA_OFFSET = 8 * 3_600_000;
const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const weekdays = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/** Day keys are "YYYY-MM-DD" calendar dates in Asia/Manila (UTC+8, no DST). */
const dayKeyOf = (iso: string | number) =>
  new Date(new Date(iso).getTime() + MANILA_OFFSET).toISOString().slice(0, 10);
const keyToDate = (key: string) => new Date(`${key}T00:00:00Z`);
const addDays = (key: string, days: number) =>
  new Date(keyToDate(key).getTime() + days * DAY).toISOString().slice(0, 10);
const weekStart = (key: string) => addDays(key, -keyToDate(key).getUTCDay());
const startOfMonth = (key: string) => `${key.slice(0, 7)}-01`;
const shiftMonth = (key: string, delta: number) => {
  const date = keyToDate(startOfMonth(key));
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 10);
};
/** Manila midnight of a day key, as an ISO instant. */
const dayStartIso = (key: string) => new Date(`${key}T00:00:00+08:00`).toISOString();
const toLocalInput = (iso: string) =>
  new Date(new Date(iso).getTime() + MANILA_OFFSET).toISOString().slice(0, 16);
const fromLocalInput = (value: string) => new Date(`${value}:00+08:00`).toISOString();
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-PH", { timeStyle: "short", timeZone: "Asia/Manila" });
const dayLabel = (key: string) =>
  keyToDate(key).toLocaleDateString("en-PH", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

function visibleRange(view: View, cursor: string) {
  if (view === "Week") {
    const start = weekStart(cursor);
    return { start, days: 7 };
  }
  const start = weekStart(startOfMonth(cursor));
  const monthEnd = shiftMonth(cursor, 1);
  const spanDays = (keyToDate(monthEnd).getTime() - keyToDate(start).getTime()) / DAY;
  return { start, days: Math.ceil(spanDays / 7) * 7 };
}

const emptyDraft = (cursorDay: string): Draft => ({
  id: null,
  title: "",
  starts: `${cursorDay}T09:00`,
  ends: "",
  kind: "study",
  course: "",
  notes: "",
});

export function CalendarPage({
  onOpenDeadline,
  onSessionExpired,
}: {
  onOpenDeadline: (item: CalendarItem) => void;
  onSessionExpired: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const today = dayKeyOf(now);
  const [view, setView] = useState<View>("Month");
  const [cursor, setCursor] = useState(today);
  const [feed, setFeed] = useState<CalendarFeed | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => {
    setNow(Date.now());
    setTick((value) => value + 1);
  };
  const { start, days } = visibleRange(view, cursor);

  useEffect(() => {
    const controller = new AbortController();
    const from = dayStartIso(start);
    const to = dayStartIso(addDays(start, days));
    api<CalendarFeed>(`/calendar?${new URLSearchParams({ from, to })}`, {
      signal: controller.signal,
    })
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
  }, [start, days, tick, onSessionExpired]);

  function move(direction: -1 | 1) {
    setCursor(view === "Week" ? addDays(cursor, 7 * direction) : shiftMonth(cursor, direction));
  }

  function openItem(item: CalendarItem) {
    if (item.source === "activity") return onOpenDeadline(item);
    setDraft({
      id: item.id,
      title: item.title,
      starts: toLocalInput(item.starts_at),
      ends: item.ends_at ? toLocalInput(item.ends_at) : "",
      kind: item.kind === "deadline" ? "personal" : item.kind,
      course: item.course_id ?? "",
      notes: item.notes ?? "",
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const title = draft.title.trim();
    if (!title) return toast("Enter an event title.", "error");
    if (!draft.starts) return toast("Choose when the event starts.", "error");
    if (draft.ends && draft.ends < draft.starts)
      return toast("The event cannot end before it starts.", "error");
    const editing = draft.id !== null;
    const notes = draft.notes.trim();
    const body: Record<string, unknown> = {
      title,
      starts_at: fromLocalInput(draft.starts),
      kind: draft.kind,
    };
    if (draft.ends) body.ends_at = fromLocalInput(draft.ends);
    else if (editing) body.ends_at = null;
    if (notes) body.notes = notes;
    else if (editing) body.notes = null;
    if (draft.course) body.course_id = draft.course;
    else if (editing) body.course_id = null;
    setBusy(true);
    try {
      await api(editing ? `/calendar/events/${draft.id}` : "/calendar/events", {
        method: editing ? "PATCH" : "POST",
        body,
      });
      toast(editing ? "Event updated." : "Event added.");
      setDraft(null);
      reload();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!draft?.id) return;
    if (!window.confirm(`Delete "${draft.title}"? This cannot be undone.`)) return;
    setBusy(true);
    try {
      await api(`/calendar/events/${draft.id}`, { method: "DELETE" });
      toast("Event deleted.");
      setDraft(null);
      reload();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    } finally {
      setBusy(false);
    }
  }

  const items = feed?.items ?? [];
  const byDay = new Map<string, CalendarItem[]>();
  for (const item of [...items].sort((a, b) => a.starts_at.localeCompare(b.starts_at))) {
    const key = dayKeyOf(item.starts_at);
    byDay.set(key, [...(byDay.get(key) ?? []), item]);
  }
  const gridDays = Array.from({ length: days }, (_, i) => addDays(start, i));
  const title =
    view === "Week"
      ? `${dayLabelShort(start)} – ${dayLabelShort(addDays(start, 6))}`
      : `${months[keyToDate(cursor).getUTCMonth()]} ${keyToDate(cursor).getUTCFullYear()}`;
  const cursorMonth = cursor.slice(0, 7);
  const agendaDays = [...byDay.keys()].filter((key) => key.startsWith(cursorMonth)).sort();
  const upcoming = items
    .filter((item) => {
      const at = Date.parse(item.starts_at);
      return at >= now && at < now + 7 * DAY;
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  const chip = (item: CalendarItem) => (
    <button
      type="button"
      key={item.id}
      className={`calendar-event ${item.source === "activity" ? "deadline" : "personal"}${
        item.submitted ? " submitted" : ""
      }`}
      onClick={() => openItem(item)}
      title={`${item.title} · ${academicDate(item.starts_at)}`}
    >
      {item.submitted && <Check size={10} aria-label="Submitted" />}
      {timeOf(item.starts_at)} {item.title}
      {item.course_code ? ` · ${item.course_code}` : ""}
    </button>
  );

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR SCHEDULE</span>
          <h1>Academic Calendar</h1>
          <p>Your activity deadlines and personal study events in one view.</p>
        </div>
        <button className="btn primary" onClick={() => setDraft(emptyDraft(today))}>
          <Plus size={17} /> Add study event
        </button>
      </div>
      {draft && (
        <form className="card learning-form calendar-form" onSubmit={save}>
          <h2>{draft.id ? "Edit event" : "New study event"}</h2>
          <label>
            Event title
            <input
              aria-label="Event title"
              value={draft.title}
              maxLength={200}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
          </label>
          <div className="calendar-form-row">
            <label>
              Starts
              <input
                aria-label="Starts"
                type="datetime-local"
                value={draft.starts}
                onChange={(event) => setDraft({ ...draft, starts: event.target.value })}
              />
            </label>
            <label>
              Ends
              <input
                aria-label="Ends"
                type="datetime-local"
                value={draft.ends}
                onChange={(event) => setDraft({ ...draft, ends: event.target.value })}
              />
            </label>
          </div>
          <div className="calendar-form-row">
            <label>
              Event type
              <select
                aria-label="Event type"
                value={draft.kind}
                onChange={(event) => setDraft({ ...draft, kind: event.target.value as EventKind })}
              >
                <option value="study">Study</option>
                <option value="reminder">Reminder</option>
                <option value="personal">Personal</option>
              </select>
            </label>
            <label>
              Course
              <select
                aria-label="Course"
                value={draft.course}
                onChange={(event) => setDraft({ ...draft, course: event.target.value })}
              >
                <option value="">No course</option>
                {(feed?.courses ?? []).map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.code} · {course.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Notes
            <textarea
              aria-label="Notes"
              rows={3}
              value={draft.notes}
              onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
            />
          </label>
          <div className="announcement-actions">
            <button className="btn primary" type="submit" disabled={busy}>
              Save event
            </button>
            {draft.id && (
              <button className="btn secondary" type="button" disabled={busy} onClick={remove}>
                Delete event
              </button>
            )}
            <button
              className="btn tertiary"
              type="button"
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="calendar-toolbar card">
        <div>
          <button className="icon-btn" aria-label="Previous" onClick={() => move(-1)}>
            <ChevronLeft size={19} />
          </button>
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="Next" onClick={() => move(1)}>
            <ChevronRight size={19} />
          </button>
          <button
            className="btn tertiary small"
            onClick={() => {
              const current = Date.now();
              setNow(current);
              setCursor(dayKeyOf(current));
            }}
          >
            Today
          </button>
        </div>
        <div className="view-pills">
          {(["Month", "Week", "Agenda"] as const).map((v) => (
            <button
              className={view === v ? "active" : ""}
              aria-pressed={view === v}
              onClick={() => setView(v)}
              key={v}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p className="admin-message" role="alert">
          {error}{" "}
          <button className="text-btn" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {!feed && !error && <p role="status">Loading calendar…</p>}
      <div className="calendar-layout">
        <div className="calendar card">
          {view === "Agenda" ? (
            <div className="calendar-agenda">
              {agendaDays.map((key) => (
                <section key={key} className="upcoming-day">
                  <span>{dayLabel(key).toUpperCase()}</span>
                  {byDay.get(key)!.map((item) => (
                    <div className="agenda-row" key={item.id}>
                      {chip(item)}
                    </div>
                  ))}
                </section>
              ))}
              {feed && !agendaDays.length && (
                <p className="calendar-empty">Nothing scheduled this month.</p>
              )}
            </div>
          ) : (
            <>
              <div className="weekdays">
                {weekdays.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </div>
              <div className={`calendar-grid ${view === "Week" ? "week" : ""}`}>
                {gridDays.map((key) => (
                  <div
                    className={`${key === today ? "today" : ""} ${
                      view === "Month" && !key.startsWith(cursorMonth) ? "muted" : ""
                    }`}
                    key={key}
                  >
                    <span>{Number(key.slice(8))}</span>
                    {byDay.get(key)?.map(chip)}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        <aside className="card upcoming-panel">
          <div className="section-head">
            <div>
              <h2>Upcoming</h2>
              <p>Next 7 days</p>
            </div>
          </div>
          <div className="upcoming-day">
            {upcoming.map((item) => (
              <article key={item.id}>
                <i className={item.source === "activity" ? "red" : "gold"} />
                <div>
                  <strong>{item.title}</strong>
                  <p>
                    {item.course_code ? `${item.course_code} · ` : ""}
                    {academicDate(item.starts_at)}
                    {item.submitted ? " · Submitted" : ""}
                  </p>
                </div>
              </article>
            ))}
            {!upcoming.length && <p>Nothing coming up in the loaded range.</p>}
          </div>
          <hr />
          <div className="calendar-legend">
            <span>
              <i className="red" />
              Activity deadlines
            </span>
            <span>
              <i className="gold" />
              Personal events
            </span>
          </div>
        </aside>
      </div>
    </div>
  );
}

function dayLabelShort(key: string) {
  return keyToDate(key).toLocaleDateString("en-PH", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
