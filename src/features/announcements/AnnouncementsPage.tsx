import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Bell, Check, Pin } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage, type Role } from "../../app/api";

export type Announcement = {
  id: string;
  course_id: string | null;
  course_code: string | null;
  course_title: string | null;
  author_id: string;
  author_name: string;
  title: string;
  body: string;
  pinned: boolean;
  status: "Active" | "Inactive";
  created_at: string;
  updated_at: string;
  read: boolean;
  can_edit: boolean;
};
type Feed = {
  announcements: Announcement[];
  unread: number;
  courses: { id: string; code: string; title: string }[];
  canPostGlobal: boolean;
};

/** Tells the header bell to refetch its unread count. */
const notifyChanged = () => window.dispatchEvent(new CustomEvent("lms-announcements-changed"));
const formatDate = (value: string) =>
  new Date(value).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });

export function AnnouncementsPage({
  role,
  onSessionExpired,
}: {
  role: Role;
  onSessionExpired: () => void;
}) {
  const isStaff = role === "Instructor" || role === "Administrator";
  const [filter, setFilter] = useState("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", body: "" });
  const [composer, setComposer] = useState({ course: "", title: "", body: "", pinned: false });
  const [busy, setBusy] = useState(false);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (filter !== "all") params.set("courseId", filter);
    if (isStaff && showInactive) params.set("includeInactive", "true");
    const query = params.size ? `?${params}` : "";
    api<Feed>(`/announcements${query}`, { signal: controller.signal })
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
  }, [filter, showInactive, isStaff, tick, onSessionExpired]);

  /** Runs a write request, reporting success or failure with a toast. */
  async function run(
    path: string,
    options: { method: string; body?: object },
    success: string,
  ): Promise<boolean> {
    setBusy(true);
    try {
      await api(path, options);
      toast(success);
      reload();
      notifyChanged();
      return true;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else toast(errorMessage(failure), "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function toggle(item: Announcement) {
    const open = expanded.has(item.id);
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
    if (open || item.read) return;
    setFeed(
      (current) =>
        current && {
          ...current,
          unread: Math.max(0, current.unread - 1),
          announcements: current.announcements.map((entry) =>
            entry.id === item.id ? { ...entry, read: true } : entry,
          ),
        },
    );
    api(`/announcements/${item.id}/read`, { method: "POST" })
      .then(notifyChanged)
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else toast(errorMessage(failure), "error");
        reload();
      });
  }

  async function post(event: FormEvent) {
    event.preventDefault();
    if (!feed) return;
    const target = composer.course || defaultTarget(feed);
    if (!target) return toast("Choose where to post this announcement.", "error");
    if (!composer.title.trim() || !composer.body.trim())
      return toast("Enter a title and a message.", "error");
    const ok = await run(
      "/announcements",
      {
        method: "POST",
        body: {
          course_id: target === "global" ? null : target,
          title: composer.title.trim(),
          body: composer.body.trim(),
          pinned: composer.pinned,
        },
      },
      "Announcement posted.",
    );
    if (ok) setComposer({ course: composer.course, title: "", body: "", pinned: false });
  }

  async function saveEdit(event: FormEvent, item: Announcement) {
    event.preventDefault();
    if (!draft.title.trim() || !draft.body.trim())
      return toast("Enter a title and a message.", "error");
    const ok = await run(
      `/announcements/${item.id}`,
      { method: "PATCH", body: { title: draft.title.trim(), body: draft.body.trim() } },
      "Announcement updated.",
    );
    if (ok) setEditing(null);
  }

  function deactivate(item: Announcement) {
    if (!window.confirm(`Deactivate "${item.title}"? Students will no longer see it.`)) return;
    void run(
      `/announcements/${item.id}`,
      { method: "PATCH", body: { status: "Inactive" } },
      "Announcement deactivated.",
    );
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
          <p role="status">Loading announcements…</p>
        )}
      </div>
    );
  }

  const visible = feed.announcements.filter((item) => !unreadOnly || !item.read);
  const target = composer.course || defaultTarget(feed);
  const canCompose = feed.courses.length > 0 || feed.canPostGlobal;
  return (
    <div className="page">
      <Heading
        action={
          <button
            className="btn tertiary"
            disabled={busy || feed.unread === 0}
            onClick={() =>
              void run("/announcements/read-all", { method: "POST" }, "All marked as read.")
            }
          >
            <Check size={16} /> Mark all as read
          </button>
        }
      />
      {error && (
        <p className="admin-message" role="alert">
          {error}{" "}
          <button className="text-btn" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {isStaff && (
        <form className="card learning-form announcement-composer" onSubmit={post}>
          <h2>New announcement</h2>
          {canCompose ? (
            <>
              <label>
                Course
                <select
                  aria-label="Course"
                  value={target}
                  onChange={(event) => setComposer({ ...composer, course: event.target.value })}
                >
                  {feed.courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.code} · {course.title}
                    </option>
                  ))}
                  {feed.canPostGlobal && <option value="global">University-wide</option>}
                </select>
              </label>
              <label>
                Title
                <input
                  value={composer.title}
                  maxLength={200}
                  onChange={(event) => setComposer({ ...composer, title: event.target.value })}
                />
              </label>
              <label>
                Message
                <textarea
                  rows={4}
                  value={composer.body}
                  onChange={(event) => setComposer({ ...composer, body: event.target.value })}
                />
              </label>
              <label className="announcement-check">
                <input
                  type="checkbox"
                  checked={composer.pinned}
                  onChange={(event) => setComposer({ ...composer, pinned: event.target.checked })}
                />
                Pin to top
              </label>
              <div>
                <button className="btn primary" type="submit" disabled={busy}>
                  Post announcement
                </button>
              </div>
            </>
          ) : (
            <p>You have no assigned courses to post announcements to.</p>
          )}
        </form>
      )}
      <div className="filter-bar announcement-filters">
        <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>
          All
        </button>
        <button className={filter === "global" ? "active" : ""} onClick={() => setFilter("global")}>
          University-wide
        </button>
        {feed.courses.map((course) => (
          <button
            className={filter === course.id ? "active" : ""}
            onClick={() => setFilter(course.id)}
            key={course.id}
          >
            {course.code}
          </button>
        ))}
        <button
          className={unreadOnly ? "active" : ""}
          aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly(!unreadOnly)}
        >
          Unread
        </button>
        {isStaff && (
          <button
            className={showInactive ? "active" : ""}
            aria-pressed={showInactive}
            onClick={() => setShowInactive(!showInactive)}
          >
            Show inactive
          </button>
        )}
      </div>
      <div className="announcement-layout">
        <main className="announcement-list">
          {visible.map((item, i) => {
            const open = expanded.has(item.id);
            return (
              <article
                className={`card full-announcement ${item.read ? "" : "unread"}`}
                key={item.id}
              >
                <div className={`announcement-icon a${i % 3}`}>
                  <Bell size={18} />
                </div>
                <div>
                  <div className="announcement-meta">
                    <Badge tone={item.course_code ? "course" : "university"}>
                      {item.course_code ?? "University-wide"}
                    </Badge>
                    {item.pinned && (
                      <Badge tone="neutral">
                        <Pin size={11} /> Pinned
                      </Badge>
                    )}
                    {item.status === "Inactive" && <Badge tone="neutral">Inactive</Badge>}
                    <span>{formatDate(item.created_at)}</span>
                    {!item.read && <i title="Unread" />}
                  </div>
                  {editing === item.id ? (
                    <form
                      className="learning-form"
                      onSubmit={(event) => void saveEdit(event, item)}
                    >
                      <label>
                        Edit announcement heading
                        <input
                          value={draft.title}
                          maxLength={200}
                          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                        />
                      </label>
                      <label>
                        Edit announcement text
                        <textarea
                          rows={4}
                          value={draft.body}
                          onChange={(event) => setDraft({ ...draft, body: event.target.value })}
                        />
                      </label>
                      <div className="announcement-actions">
                        <button className="btn primary small" type="submit" disabled={busy}>
                          Save changes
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
                    <>
                      <h2>{item.title}</h2>
                      <span>
                        {item.author_name}
                        {item.course_title ? ` · ${item.course_title}` : ""}
                      </span>
                      <p className={open ? "" : "announcement-clamped"}>{item.body}</p>
                      <button
                        className="text-btn"
                        aria-expanded={open}
                        onClick={() => toggle(item)}
                      >
                        {open ? "Hide details" : "View details"} <ArrowRight size={14} />
                      </button>
                    </>
                  )}
                  {item.can_edit && editing !== item.id && (
                    <div className="announcement-actions">
                      <button
                        className="btn tertiary small"
                        onClick={() => {
                          setDraft({ title: item.title, body: item.body });
                          setEditing(item.id);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        className="btn tertiary small"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            `/announcements/${item.id}`,
                            { method: "PATCH", body: { pinned: !item.pinned } },
                            item.pinned ? "Announcement unpinned." : "Announcement pinned.",
                          )
                        }
                      >
                        {item.pinned ? "Unpin" : "Pin"}
                      </button>
                      {item.status === "Active" ? (
                        <button
                          className="btn tertiary small"
                          disabled={busy}
                          onClick={() => deactivate(item)}
                        >
                          Deactivate
                        </button>
                      ) : (
                        <button
                          className="btn tertiary small"
                          disabled={busy}
                          onClick={() =>
                            void run(
                              `/announcements/${item.id}`,
                              { method: "PATCH", body: { status: "Active" } },
                              "Announcement reactivated.",
                            )
                          }
                        >
                          Reactivate
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
          {!visible.length && (
            <div className="card learning-state">
              <p>
                {unreadOnly ? "You have no unread announcements." : "No announcements to show yet."}
              </p>
            </div>
          )}
        </main>
        <aside className="card announcement-aside">
          <h3>Announcement summary</h3>
          <div>
            <span>
              <strong>{feed.unread}</strong>
              <small>Unread</small>
            </span>
            <span>
              <strong>{feed.announcements.length}</strong>
              <small>Shown</small>
            </span>
          </div>
        </aside>
      </div>
    </div>
  );
}

function defaultTarget(feed: Feed) {
  return feed.courses[0]?.id ?? (feed.canPostGlobal ? "global" : "");
}

function Heading({ action }: { action?: React.ReactNode }) {
  return (
    <div className="page-heading">
      <div>
        <span className="eyebrow">STAY INFORMED</span>
        <h1>Announcements</h1>
        <p>Important university and course updates.</p>
      </div>
      {action}
    </div>
  );
}
