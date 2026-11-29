import { useEffect, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { api, ApiError, errorMessage } from "../../app/api";
import type { AttendanceStatus } from "./attendance";

type CourseAttendance = {
  course_id: string;
  course_code: string;
  course_name: string;
  present: number;
  late: number;
  absent: number;
  excused: number;
  records: { session_date: string; status: AttendanceStatus; remarks: string | null }[];
};

const formatDay = (value: string) =>
  new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString("en-PH", { dateStyle: "medium" });

export function MyAttendancePage({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [data, setData] = useState<CourseAttendance[] | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<CourseAttendance[]>("/attendance/mine", { signal: controller.signal })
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
  }, [tick, onSessionExpired]);

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">CLASS RECORDS</span>
          <h1>My Attendance</h1>
          <p>Your attendance record for each enrolled course.</p>
        </div>
      </div>
      {!data ? (
        error ? (
          <div className="card learning-state" role="alert">
            <p>{error}</p>
            <button className="btn secondary" onClick={() => setTick((value) => value + 1)}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status">Loading attendance…</p>
        )
      ) : !data.length ? (
        <div className="card learning-state">
          <p>No attendance has been recorded for you yet.</p>
        </div>
      ) : (
        data.map((course) => {
          const total = course.present + course.late + course.absent + course.excused;
          return (
            <section className="card platform-form" key={course.course_id}>
              <h2>
                {course.course_code} · {course.course_name}
              </h2>
              <p className="platform-counts">
                <Badge tone="neutral">Present {course.present}</Badge>
                <Badge tone="neutral">Late {course.late}</Badge>
                <Badge tone="neutral">Absent {course.absent}</Badge>
                <Badge tone="neutral">Excused {course.excused}</Badge>
                <span>{total} sessions recorded</span>
              </p>
              {course.records.length ? (
                <div className="platform-table-wrap">
                  <table className="platform-table">
                    <caption className="sr-only">
                      Attendance records for {course.course_code}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">Status</th>
                        <th scope="col">Remarks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {course.records.map((record) => (
                        <tr key={record.session_date}>
                          <th scope="row">{formatDay(record.session_date)}</th>
                          <td>{record.status}</td>
                          <td>{record.remarks || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>No sessions recorded yet.</p>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
