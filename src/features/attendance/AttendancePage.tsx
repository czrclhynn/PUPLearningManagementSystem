import { useEffect, useState, type FormEvent } from "react";
import { Check } from "lucide-react";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage, type Role } from "../../app/api";
import { useCourseOptions } from "../courses/useCourseOptions";
import { attendanceStatuses, manilaToday, percent, type AttendanceStatus } from "./attendance";

type RosterStudent = {
  id: string;
  name: string;
  status: AttendanceStatus | null;
  remarks: string | null;
};
type Roster = { date: string; students: RosterStudent[] };
type Summary = {
  sessions: number;
  students: {
    id: string;
    name: string;
    present: number;
    late: number;
    absent: number;
    excused: number;
    rate: string | null;
  }[];
};
type Entry = { status: AttendanceStatus; remarks: string };

export function AttendancePage({
  role,
  onSessionExpired,
}: {
  role: Role;
  onSessionExpired: () => void;
}) {
  const readOnly = role !== "Instructor";
  const { courses, error: courseError, retry } = useCourseOptions(role, onSessionExpired);
  const [courseId, setCourseId] = useState("");
  const [date, setDate] = useState(manilaToday);
  const [roster, setRoster] = useState<Roster | null>(null);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const selected = courseId || courses?.[0]?.id || "";

  function fail(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
    else setError(errorMessage(failure));
  }

  useEffect(() => {
    if (!selected || !date) return;
    const controller = new AbortController();
    api<Roster>(`/attendance/courses/${selected}?date=${encodeURIComponent(date)}`, {
      signal: controller.signal,
    })
      .then((result) => {
        setRoster(result);
        setEntries(
          Object.fromEntries(
            result.students.map((student) => [
              student.id,
              { status: student.status ?? "Present", remarks: student.remarks ?? "" },
            ]),
          ),
        );
        setError("");
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) fail(failure);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, date, tick]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    api<Summary>(`/attendance/courses/${selected}/summary`, { signal: controller.signal })
      .then(setSummary)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) fail(failure);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, tick]);

  const update = (id: string, patch: Partial<Entry>) =>
    setEntries((current) => ({ ...current, [id]: { ...current[id]!, ...patch } }));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!roster?.students.length) return;
    setSaving(true);
    try {
      await api(`/attendance/courses/${selected}`, {
        method: "PUT",
        body: {
          session_date: date,
          records: roster.students.map((student) => {
            const entry = entries[student.id]!;
            const remarks = entry.remarks.trim();
            return {
              student_id: student.id,
              status: entry.status,
              ...(remarks ? { remarks } : {}),
            };
          }),
        },
      });
      toast("Attendance saved.");
      setTick((value) => value + 1);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
    } finally {
      setSaving(false);
    }
  }

  const heading = (
    <div className="page-heading">
      <div>
        <span className="eyebrow">CLASS RECORDS</span>
        <h1>Attendance</h1>
        <p>Record who attended each class session.</p>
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
          <p>You have no assigned courses yet.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="page">
      {heading}
      <form className="card learning-form platform-form" onSubmit={(event) => void save(event)}>
        <div className="platform-controls">
          <label>
            Course
            <select
              aria-label="Course"
              value={selected}
              onChange={(event) => {
                setRoster(null);
                setSummary(null);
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
          <label>
            Session date
            <input
              aria-label="Session date"
              type="date"
              value={date}
              max={manilaToday()}
              onChange={(event) => event.target.value && setDate(event.target.value)}
            />
          </label>
        </div>
        {error && (
          <p className="admin-message" role="alert">
            {error}{" "}
            <button type="button" className="text-btn" onClick={() => setTick((v) => v + 1)}>
              Try again
            </button>
          </p>
        )}
        {!roster ? (
          !error && <p role="status">Loading roster…</p>
        ) : !roster.students.length ? (
          <p>No students are enrolled in this course.</p>
        ) : (
          <>
            <div className="platform-table-wrap">
              <table className="platform-table">
                <caption className="sr-only">Attendance roster for {roster.date}</caption>
                <thead>
                  <tr>
                    <th scope="col">Student</th>
                    <th scope="col">Status</th>
                    <th scope="col">Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.students.map((student) => {
                    const entry = entries[student.id];
                    if (!entry) return null;
                    return (
                      <tr key={student.id}>
                        <th scope="row">{student.name}</th>
                        <td>
                          <select
                            aria-label={`Attendance for ${student.name}`}
                            value={entry.status}
                            disabled={readOnly}
                            onChange={(event) =>
                              update(student.id, { status: event.target.value as AttendanceStatus })
                            }
                          >
                            {attendanceStatuses.map((status) => (
                              <option key={status}>{status}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            aria-label={`Remarks for ${student.name}`}
                            value={entry.remarks}
                            maxLength={200}
                            disabled={readOnly}
                            onChange={(event) =>
                              update(student.id, { remarks: event.target.value })
                            }
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!readOnly && (
              <div className="platform-actions">
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() =>
                    setEntries((current) =>
                      Object.fromEntries(
                        Object.entries(current).map(([id, entry]) => [
                          id,
                          { ...entry, status: "Present" as const },
                        ]),
                      ),
                    )
                  }
                >
                  <Check size={16} /> Mark all present
                </button>
                <button className="btn primary" type="submit" disabled={saving}>
                  {saving ? "Saving…" : "Save attendance"}
                </button>
              </div>
            )}
          </>
        )}
      </form>
      <section className="card platform-form">
        <h2>Attendance summary</h2>
        {!summary ? (
          <p role="status">Loading summary…</p>
        ) : !summary.students.length ? (
          <p>No students are enrolled in this course.</p>
        ) : (
          <div className="platform-table-wrap">
            <table className="platform-table">
              <caption className="sr-only">
                Attendance summary across {summary.sessions} sessions
              </caption>
              <thead>
                <tr>
                  <th scope="col">Student</th>
                  <th scope="col">Present</th>
                  <th scope="col">Late</th>
                  <th scope="col">Absent</th>
                  <th scope="col">Excused</th>
                  <th scope="col">Attendance rate ({summary.sessions} sessions)</th>
                </tr>
              </thead>
              <tbody>
                {summary.students.map((student) => (
                  <tr key={student.id}>
                    <th scope="row">{student.name}</th>
                    <td>{student.present}</td>
                    <td>{student.late}</td>
                    <td>{student.absent}</td>
                    <td>{student.excused}</td>
                    <td>{percent(student.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
