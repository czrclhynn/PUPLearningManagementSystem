import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Bookmark, Lock, MessageCircle, Plus, X } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage, type Role } from "../../app/api";
import { initials } from "../../app/navigation";

type Status = "Active" | "Inactive";
type Thread = {
  id: string;
  course_id: string;
  course_code: string;
  author_id: string;
  author_name: string;
  author_role: Role;
  title: string;
  body: string;
  pinned: boolean;
  locked: boolean;
  status: Status;
  reply_count: number;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  can_edit: boolean;
  can_moderate: boolean;
};
type Reply = {
  id: string;
  author_id: string;
  author_name: string;
  author_role: Role;
  body: string;
  status: Status;
  created_at: string;
  updated_at: string;
  can_edit: boolean;
};
type CourseRef = { id: string; code: string; title: string };
type Feed = { threads: Thread[]; courses: CourseRef[] };
type Detail = { thread: Thread; replies: Reply[] };

const formatDate = (value: string) =>
  new Date(value).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });

export function DiscussionsPage({
  role,
  onSessionExpired,
}: {
  role: Role;
  onSessionExpired: () => void;
}) {
  const readOnly = role === "Administrator";
  const [filter, setFilter] = useState("all");
  const [showHidden, setShowHidden] = useState(false);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [composing, setComposing] = useState(false);
  const [composer, setComposer] = useState({ course: "", title: "", body: "" });
  const [reply, setReply] = useState("");
  const [editThread, setEditThread] = useState<{ title: string; body: string } | null>(null);
  const [editReply, setEditReply] = useState<{ id: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (filter !== "all") params.set("courseId", filter);
    if (showHidden) params.set("includeInactive", "true");
    const suffix = params.size ? `?${params}` : "";
    api<Feed>(`/discussions${suffix}`, { signal: controller.signal })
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
  }, [filter, showHidden, tick, onSessionExpired]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    api<Detail>(`/discussions/${selected}`, { signal: controller.signal })
      .then((next) => {
        setDetail(next);
        setDetailError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setDetailError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [selected, tick, onSessionExpired]);

  async function run(
    path: string,
    method: string,
    body: object,
    success: string,
  ): Promise<boolean> {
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

  async function postThread(event: FormEvent) {
    event.preventDefault();
    const course = composer.course || feed?.courses[0]?.id;
    if (!course) return toast("Choose a course.", "error");
    if (!composer.title.trim() || !composer.body.trim())
      return toast("Enter a title and a message.", "error");
    const ok = await run(
      "/discussions",
      "POST",
      { course_id: course, title: composer.title.trim(), body: composer.body.trim() },
      "Thread posted.",
    );
    if (ok) {
      setComposing(false);
      setComposer({ course: "", title: "", body: "" });
    }
  }

  async function postReply(event: FormEvent, thread: Thread) {
    event.preventDefault();
    if (!reply.trim()) return toast("Write a reply first.", "error");
    const path = `/discussions/${thread.id}/replies`;
    if (await run(path, "POST", { body: reply.trim() }, "Reply posted.")) setReply("");
  }

  async function saveThread(event: FormEvent, thread: Thread) {
    event.preventDefault();
    if (!editThread?.title.trim() || !editThread.body.trim())
      return toast("Enter a title and a message.", "error");
    const ok = await run(
      `/discussions/${thread.id}`,
      "PATCH",
      { title: editThread.title.trim(), body: editThread.body.trim() },
      "Thread updated.",
    );
    if (ok) setEditThread(null);
  }

  async function saveReply(event: FormEvent, thread: Thread) {
    event.preventDefault();
    if (!editReply?.body.trim()) return toast("Write a reply first.", "error");
    const ok = await run(
      `/discussions/${thread.id}/replies/${editReply.id}`,
      "PATCH",
      { body: editReply.body.trim() },
      "Reply updated.",
    );
    if (ok) setEditReply(null);
  }

  const patchThread = (thread: Thread, body: object, success: string) =>
    void run(`/discussions/${thread.id}`, "PATCH", body, success);
  const patchReply = (thread: Thread, item: Reply, status: Status, success: string) =>
    void run(`/discussions/${thread.id}/replies/${item.id}`, "PATCH", { status }, success);

  function deleteThread(thread: Thread) {
    if (!window.confirm(`Delete "${thread.title}"? It will no longer be visible.`)) return;
    patchThread(thread, { status: "Inactive" }, "Thread deleted.");
  }
  function deleteReply(thread: Thread, item: Reply) {
    if (!window.confirm("Delete this reply? It will no longer be visible.")) return;
    patchReply(thread, item, "Inactive", "Reply deleted.");
  }

  const author = (name: string, authorRole: Role) => (
    <strong>
      {name}
      {authorRole === "Instructor" && <Badge tone="gold">Instructor</Badge>}
    </strong>
  );

  if (selected) {
    const thread = detail?.thread.id === selected ? detail.thread : null;
    return (
      <div className="page">
        <button
          className="btn tertiary"
          onClick={() => {
            setSelected(null);
            setDetail(null);
            setDetailError("");
            setEditThread(null);
            setEditReply(null);
            setReply("");
            reload();
          }}
        >
          <ArrowLeft size={16} /> Back to discussions
        </button>
        {!thread && detailError && (
          <div className="card learning-state" role="alert">
            <p>{detailError}</p>
            <button className="btn secondary" onClick={reload}>
              Try again
            </button>
          </div>
        )}
        {!thread && !detailError && <p role="status">Loading thread…</p>}
        {thread && detail && (
          <>
            <article className="discussion-card card">
              <div className="pinned-label">
                {thread.pinned && (
                  <>
                    <Bookmark size={14} /> PINNED
                  </>
                )}
                {thread.locked && (
                  <>
                    <Lock size={14} /> LOCKED
                  </>
                )}
                {thread.status === "Inactive" && <Badge tone="neutral">Hidden</Badge>}
              </div>
              <div className="discussion-author">
                <div className="avatar small">{initials(thread.author_name)}</div>
                <div>
                  {author(thread.author_name, thread.author_role)}
                  <span>
                    {thread.course_code} · {formatDate(thread.created_at)}
                  </span>
                </div>
              </div>
              {editThread ? (
                <form
                  className="learning-form"
                  onSubmit={(event) => void saveThread(event, thread)}
                >
                  <label>
                    Thread title
                    <input
                      aria-label="Thread title"
                      maxLength={200}
                      value={editThread.title}
                      onChange={(event) =>
                        setEditThread({ ...editThread, title: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Message
                    <textarea
                      aria-label="Message"
                      rows={4}
                      value={editThread.body}
                      onChange={(event) =>
                        setEditThread({ ...editThread, body: event.target.value })
                      }
                    />
                  </label>
                  <div className="announcement-actions">
                    <button className="btn primary small" type="submit" disabled={busy}>
                      Save changes
                    </button>
                    <button
                      className="btn tertiary small"
                      type="button"
                      onClick={() => setEditThread(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <h1>{thread.title}</h1>
                  <p>{thread.body}</p>
                </>
              )}
              {!readOnly && !editThread && (thread.can_edit || thread.can_moderate) && (
                <div className="announcement-actions">
                  {thread.can_edit && (
                    <button
                      className="btn tertiary small"
                      onClick={() => setEditThread({ title: thread.title, body: thread.body })}
                    >
                      Edit
                    </button>
                  )}
                  {thread.can_edit && !thread.can_moderate && thread.status === "Active" && (
                    <button
                      className="btn tertiary small"
                      disabled={busy}
                      onClick={() => deleteThread(thread)}
                    >
                      Delete
                    </button>
                  )}
                  {thread.can_moderate && (
                    <>
                      <button
                        className="btn tertiary small"
                        disabled={busy}
                        onClick={() =>
                          patchThread(
                            thread,
                            { pinned: !thread.pinned },
                            thread.pinned ? "Thread unpinned." : "Thread pinned.",
                          )
                        }
                      >
                        {thread.pinned ? "Unpin" : "Pin"}
                      </button>
                      <button
                        className="btn tertiary small"
                        disabled={busy}
                        onClick={() =>
                          patchThread(
                            thread,
                            { locked: !thread.locked },
                            thread.locked ? "Thread unlocked." : "Thread locked.",
                          )
                        }
                      >
                        {thread.locked ? "Unlock" : "Lock"}
                      </button>
                      <button
                        className="btn tertiary small"
                        disabled={busy}
                        onClick={() =>
                          patchThread(
                            thread,
                            { status: thread.status === "Active" ? "Inactive" : "Active" },
                            thread.status === "Active" ? "Thread hidden." : "Thread restored.",
                          )
                        }
                      >
                        {thread.status === "Active" ? "Hide" : "Unhide"}
                      </button>
                    </>
                  )}
                </div>
              )}
            </article>
            <h2>
              {detail.replies.length} {detail.replies.length === 1 ? "reply" : "replies"}
            </h2>
            {detail.replies.map((item) => (
              <article className="discussion-card card" key={item.id}>
                <div className="discussion-author">
                  <div className="avatar small">{initials(item.author_name)}</div>
                  <div>
                    {author(item.author_name, item.author_role)}
                    <span>
                      {formatDate(item.created_at)}
                      {item.status === "Inactive" ? " · Hidden" : ""}
                    </span>
                  </div>
                </div>
                {editReply?.id === item.id ? (
                  <form
                    className="learning-form"
                    onSubmit={(event) => void saveReply(event, thread)}
                  >
                    <label>
                      Edit reply
                      <textarea
                        aria-label="Edit reply"
                        rows={3}
                        value={editReply.body}
                        onChange={(event) =>
                          setEditReply({ id: item.id, body: event.target.value })
                        }
                      />
                    </label>
                    <div className="announcement-actions">
                      <button className="btn primary small" type="submit" disabled={busy}>
                        Save reply
                      </button>
                      <button
                        className="btn tertiary small"
                        type="button"
                        onClick={() => setEditReply(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <p>{item.body}</p>
                )}
                {!readOnly && !editReply && (item.can_edit || thread.can_moderate) && (
                  <div className="announcement-actions">
                    {item.can_edit && (
                      <button
                        className="btn tertiary small"
                        onClick={() => setEditReply({ id: item.id, body: item.body })}
                      >
                        Edit
                      </button>
                    )}
                    {item.can_edit && !thread.can_moderate && item.status === "Active" && (
                      <button
                        className="btn tertiary small"
                        disabled={busy}
                        onClick={() => deleteReply(thread, item)}
                      >
                        Delete
                      </button>
                    )}
                    {thread.can_moderate && (
                      <button
                        className="btn tertiary small"
                        disabled={busy}
                        onClick={() =>
                          patchReply(
                            thread,
                            item,
                            item.status === "Active" ? "Inactive" : "Active",
                            item.status === "Active" ? "Reply hidden." : "Reply restored.",
                          )
                        }
                      >
                        {item.status === "Active" ? "Hide" : "Unhide"}
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))}
            {readOnly ? (
              <p className="admin-message">Administrators have read-only access to discussions.</p>
            ) : thread.locked && !thread.can_moderate ? (
              <p className="admin-message">This thread is locked.</p>
            ) : (
              <form
                className="card learning-form"
                onSubmit={(event) => void postReply(event, thread)}
              >
                {thread.locked && <p>This thread is locked. Only moderators can reply.</p>}
                <label>
                  Your reply
                  <textarea
                    aria-label="Your reply"
                    rows={4}
                    value={reply}
                    onChange={(event) => setReply(event.target.value)}
                  />
                </label>
                <div>
                  <button className="btn primary" type="submit" disabled={busy}>
                    Post reply
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    );
  }

  const threads = feed?.threads ?? [];
  const courses = feed?.courses ?? [];
  // Instructors only see their own courses, so they moderate everything listed; this must not
  // depend on visible threads, or hiding the last thread would remove the "Show hidden" toggle.
  const isModerator = role === "Instructor" || role === "Administrator";
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">COMMUNITY</span>
          <h1>Class Discussions</h1>
          <p>Ask questions, exchange ideas, and learn with your class.</p>
        </div>
        {!readOnly && (
          <button
            className="btn primary"
            disabled={!courses.length}
            onClick={() => setComposing(true)}
          >
            <Plus size={17} /> New thread
          </button>
        )}
      </div>
      {readOnly && (
        <p className="admin-message">Administrators have read-only access to discussions.</p>
      )}
      {error && (
        <p className="admin-message" role="alert">
          {error}{" "}
          <button className="text-btn" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      <div className="discussion-layout">
        <main>
          <div className="toolbar card discussion-tools">
            <select
              aria-label="Filter by course"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="all">All courses</option>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code} · {course.title}
                </option>
              ))}
            </select>
            {isModerator && (
              <button
                className={`btn tertiary small ${showHidden ? "active" : ""}`}
                aria-pressed={showHidden}
                onClick={() => setShowHidden(!showHidden)}
              >
                Show hidden
              </button>
            )}
          </div>
          {!feed && !error && <p role="status">Loading discussions…</p>}
          {feed && !threads.length && (
            <div className="card learning-state">
              <p>
                {courses.length
                  ? "No discussions yet. Start the first thread."
                  : "You have no courses with discussions yet."}
              </p>
            </div>
          )}
          {threads.map((thread) => (
            <article className="discussion-card card" key={thread.id}>
              {(thread.pinned || thread.locked || thread.status === "Inactive") && (
                <div className="pinned-label">
                  {thread.pinned && (
                    <>
                      <Bookmark size={14} /> PINNED
                    </>
                  )}
                  {thread.locked && (
                    <>
                      <Lock size={14} /> LOCKED
                    </>
                  )}
                  {thread.status === "Inactive" && <Badge tone="neutral">Hidden</Badge>}
                </div>
              )}
              <div className="discussion-author">
                <div
                  className={`avatar small ${thread.author_role === "Instructor" ? "gold-avatar" : ""}`}
                >
                  {initials(thread.author_name)}
                </div>
                <div>
                  {author(thread.author_name, thread.author_role)}
                  <span>
                    {thread.course_code} · Last activity {formatDate(thread.last_activity_at)}
                  </span>
                </div>
              </div>
              <h2>{thread.title}</h2>
              <p>{thread.body}</p>
              <div className="discussion-footer">
                <span>
                  <MessageCircle size={17} /> {thread.reply_count}{" "}
                  {thread.reply_count === 1 ? "reply" : "replies"}
                </span>
                <button onClick={() => setSelected(thread.id)}>View thread</button>
              </div>
            </article>
          ))}
        </main>
        <aside className="card discussion-aside">
          <h3>Community guidelines</h3>
          <p>Be respectful, stay on topic, and support your ideas with academic sources.</p>
        </aside>
      </div>
      {composing && (
        <div className="modal-layer">
          <form className="compose-modal card" onSubmit={postThread}>
            <div className="section-head">
              <div>
                <h2>Start a discussion</h2>
                <p>Share a question or topic with your class.</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close"
                onClick={() => setComposing(false)}
              >
                <X size={18} />
              </button>
            </div>
            <label>
              Course
              <select
                aria-label="Course"
                value={composer.course || courses[0]?.id || ""}
                onChange={(event) => setComposer({ ...composer, course: event.target.value })}
              >
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.code} · {course.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Thread title
              <input
                aria-label="Thread title"
                maxLength={200}
                value={composer.title}
                onChange={(event) => setComposer({ ...composer, title: event.target.value })}
                placeholder="What would you like to discuss?"
              />
            </label>
            <label>
              Message
              <textarea
                aria-label="Message"
                value={composer.body}
                onChange={(event) => setComposer({ ...composer, body: event.target.value })}
                placeholder="Add context, details, or a specific question..."
              />
            </label>
            <div>
              <button type="button" className="btn secondary" onClick={() => setComposing(false)}>
                Cancel
              </button>
              <button className="btn primary" type="submit" disabled={busy}>
                Post thread
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
