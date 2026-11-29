import { useEffect, useState, type ReactNode } from "react";
import { BookOpen, MoreHorizontal, Search } from "lucide-react";
import { initials } from "../../app/navigation";
import { Badge } from "../../components/ui/Badge";
import type { Account, AdminData, Course, Editor, Enrollment, Status, Term } from "./types";
import { PAGE_SIZE, useDebounced, usePaged } from "./usePaged";

type ListProps = {
  data: AdminData;
  showInactive: boolean;
  refreshKey: number;
  busy: boolean;
  onEdit: (editor: Editor) => void;
  onSessionExpired: () => void;
  inactiveToggle: ReactNode;
};

/** Search text, page number and a page reset whenever the filters change. */
function useListState(signature: string) {
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const [page, setPage] = useState(1);
  const key = `${q}|${signature}`;
  const [lastKey, setLastKey] = useState(key);
  if (key !== lastKey) {
    setLastKey(key);
    setPage(1);
  }
  return { search, setSearch, q, page, setPage };
}

function useClampPage(total: number | undefined, page: number, setPage: (page: number) => void) {
  useEffect(() => {
    if (total === undefined) return;
    const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > last) setPage(last);
  }, [total, page, setPage]);
}

function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="search-field">
      <Search size={17} />
      <input
        aria-label={label}
        placeholder={`${label}...`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function ListFooter({
  loading,
  error,
  count,
  empty,
  page,
  total,
  onPage,
}: {
  loading: boolean;
  error: string;
  count: number;
  empty: string;
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  return (
    <>
      {loading && (
        <p className="admin-message" role="status">
          Loading…
        </p>
      )}
      {error && (
        <p className="admin-message admin-error" role="alert">
          {error}
        </p>
      )}
      {!loading && !error && !count && <p className="admin-message">{empty}</p>}
      <Pager page={page} total={total} disabled={loading} onPage={onPage} />
    </>
  );
}

function Pager({
  page,
  total,
  disabled,
  onPage,
}: {
  page: number;
  total: number;
  disabled?: boolean;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return (
    <nav className="admin-pager" aria-label="Pagination">
      <button
        className="btn secondary small"
        disabled={disabled || page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </button>
      <span role="status">
        Page {page} of {pages}
      </span>
      <button
        className="btn secondary small"
        disabled={disabled || page >= pages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

function StatusBadge({ status }: { status: Status }) {
  return <Badge tone={status === "Active" ? "submitted" : "neutral"}>{status}</Badge>;
}

export function AccountsList({
  showInactive,
  refreshKey,
  busy,
  onEdit,
  onSessionExpired,
  inactiveToggle,
}: ListProps) {
  const [role, setRole] = useState("");
  const status = showInactive ? "" : "Active";
  const list = useListState(`${role}|${status}`);
  const { result, loading, error } = usePaged<Account>(
    "/admin/accounts",
    { q: list.q, role, status },
    list.page,
    refreshKey,
    onSessionExpired,
  );
  useClampPage(result?.total, list.page, list.setPage);
  return (
    <>
      <div className="toolbar">
        <SearchBox label="Search accounts" value={list.search} onChange={list.setSearch} />
        <select
          aria-label="Filter by role"
          value={role}
          onChange={(event) => setRole(event.target.value)}
        >
          <option value="">All roles</option>
          <option value="Student">Students</option>
          <option value="Instructor">Instructors</option>
          <option value="Administrator">Administrators</option>
        </select>
        {inactiveToggle}
      </div>
      {result?.items.map((account) => (
        <div className="user-row admin-record" key={account.id}>
          <div className="avatar small">{initials(account.name)}</div>
          <span>
            <strong>{account.name}</strong>
            <small>{account.email}</small>
          </span>
          <span>{account.role}</span>
          {account.instructor_approval && account.instructor_approval !== "Approved" ? (
            <Badge tone="neutral">{account.instructor_approval}</Badge>
          ) : (
            <StatusBadge status={account.status} />
          )}
          {(account.role === "Student" || account.instructor_approval === "Approved") && (
            <button
              className="icon-btn admin-edit"
              aria-label={`Edit account ${account.name}`}
              disabled={busy}
              onClick={() => onEdit({ kind: "account", account })}
            >
              <MoreHorizontal size={18} />
            </button>
          )}
        </div>
      ))}
      <ListFooter
        loading={loading}
        error={error}
        count={result?.items.length ?? 0}
        empty="No matching accounts."
        page={list.page}
        total={result?.total ?? 0}
        onPage={list.setPage}
      />
    </>
  );
}

export function CoursesList({
  data,
  showInactive,
  refreshKey,
  busy,
  onEdit,
  onSessionExpired,
  inactiveToggle,
  terms,
}: ListProps & { terms: Term[] }) {
  const [termId, setTermId] = useState("all");
  const status = showInactive ? "" : "Active";
  const list = useListState(`${termId}|${status}`);
  const { result, loading, error } = usePaged<Course>(
    "/admin/courses",
    { q: list.q, status, termId },
    list.page,
    refreshKey,
    onSessionExpired,
  );
  useClampPage(result?.total, list.page, list.setPage);
  return (
    <>
      <div className="toolbar">
        <SearchBox label="Search courses" value={list.search} onChange={list.setSearch} />
        <select
          aria-label="Filter by term"
          value={termId}
          onChange={(event) => setTermId(event.target.value)}
        >
          <option value="all">All terms</option>
          {terms.map((term) => (
            <option value={term.id} key={term.id}>
              {term.name}
              {term.is_current ? " (current)" : ""}
            </option>
          ))}
        </select>
        {inactiveToggle}
      </div>
      {result?.items.map((course) => (
        <div className="user-row admin-record" key={course.id}>
          <div className="avatar small">
            <BookOpen size={17} />
          </div>
          <span>
            <strong>
              {course.course_code} · {course.course_name}
            </strong>
            <small>{course.description}</small>
          </span>
          <span>
            <span>
              Instructor: {course.instructor_name}
              {course.instructor_status === "Inactive" && " (Inactive)"}
            </span>
            <small>Term: {course.term_name ?? "None"}</small>
          </span>
          <StatusBadge status={course.status} />
          <button
            className="icon-btn admin-edit"
            aria-label={`Edit course ${course.course_code}`}
            disabled={busy}
            onClick={() => onEdit({ kind: "course", course })}
          >
            <MoreHorizontal size={18} />
          </button>
        </div>
      ))}
      <ListFooter
        loading={loading}
        error={error}
        count={result?.items.length ?? 0}
        empty={
          data.courses.length
            ? "No matching courses. Show inactive records or change the filters."
            : "No courses yet."
        }
        page={list.page}
        total={result?.total ?? 0}
        onPage={list.setPage}
      />
    </>
  );
}

export function EnrollmentsList({
  data,
  showInactive,
  refreshKey,
  busy,
  onEdit,
  onSessionExpired,
  inactiveToggle,
  courseId,
  onCourseId,
}: ListProps & { courseId: string; onCourseId: (id: string) => void }) {
  const status = showInactive ? "" : "Active";
  const list = useListState(`${courseId}|${status}`);
  const { result, loading, error } = usePaged<Enrollment>(
    "/admin/enrollments",
    { q: list.q, status, courseId },
    list.page,
    refreshKey,
    onSessionExpired,
  );
  useClampPage(result?.total, list.page, list.setPage);
  const students = data.accounts.filter((account) => account.role === "Student");
  return (
    <>
      <div className="toolbar">
        <SearchBox label="Search enrollments" value={list.search} onChange={list.setSearch} />
        <select
          aria-label="Filter by course"
          value={courseId}
          onChange={(event) => onCourseId(event.target.value)}
        >
          <option value="">All courses</option>
          {data.courses.map((course) => (
            <option value={course.id} key={course.id}>
              {course.course_code} · {course.course_name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by student"
          value=""
          onChange={(event) => list.setSearch(event.target.value)}
        >
          <option value="">Find a student…</option>
          {students.map((student) => (
            <option value={student.email} key={student.id}>
              {student.name} · {student.email}
            </option>
          ))}
        </select>
        {inactiveToggle}
      </div>
      {result?.items.map((enrollment) => (
        <div className="user-row admin-record" key={enrollment.id}>
          <div className="avatar small">{initials(enrollment.student_name)}</div>
          <span>
            <strong>{enrollment.student_name}</strong>
            <small>
              {new Date(enrollment.enrollment_date).toLocaleDateString()}
              {enrollment.student_status === "Inactive" && " · Inactive account"}
            </small>
          </span>
          <span>
            {enrollment.course_code} · {enrollment.course_name}
            {enrollment.course_status === "Inactive" && " (Inactive course)"}
          </span>
          <StatusBadge status={enrollment.status} />
          <button
            className="icon-btn admin-edit"
            aria-label={`Manage enrollment for ${enrollment.student_name} in ${enrollment.course_code}`}
            disabled={busy}
            onClick={() => onEdit({ kind: "enrollmentStatus", enrollment })}
          >
            <MoreHorizontal size={18} />
          </button>
        </div>
      ))}
      <ListFooter
        loading={loading}
        error={error}
        count={result?.items.length ?? 0}
        empty="No matching enrollments."
        page={list.page}
        total={result?.total ?? 0}
        onPage={list.setPage}
      />
    </>
  );
}
