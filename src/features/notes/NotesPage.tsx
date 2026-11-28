import { useEffect, useState, type FormEvent } from "react";
import { Bookmark, Pencil, Plus, Search, X } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage } from "../../app/api";

type Note = {
  id: string;
  course_id: string | null;
  course_code: string | null;
  title: string;
  body: string;
  bookmarked: boolean;
  created_at: string;
  updated_at: string;
};
type Feed = { notes: Note[]; courses: { id: string; code: string; title: string }[] };
type Draft = { id: string | null; title: string; body: string; course: string };

const formatDate = (value: string) =>
  new Date(value).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });

export function NotesPage({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [filter, setFilter] = useState("all");
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (filter !== "all") params.set("courseId", filter);
    if (bookmarkedOnly) params.set("bookmarked", "true");
    if (query) params.set("q", query);
    const suffix = params.size ? `?${params}` : "";
    api<Feed>(`/notes${suffix}`, { signal: controller.signal })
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
  }, [filter, bookmarkedOnly, query, tick, onSessionExpired]);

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

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const title = draft.title.trim();
    if (!title) return toast("Enter a note title.", "error");
    const body = { title, body: draft.body, course_id: draft.course || null };
    const ok = draft.id
      ? await run(`/notes/${draft.id}`, "PATCH", body, "Note saved.")
      : await run("/notes", "POST", body, "Note created.");
    if (ok) setDraft(null);
  }

  async function remove() {
    if (!draft?.id) return;
    if (!window.confirm(`Delete "${draft.title}"? This cannot be undone.`)) return;
    if (await run(`/notes/${draft.id}`, "DELETE", undefined, "Note deleted.")) setDraft(null);
  }

  const toggleBookmark = (note: Note) =>
    void run(
      `/notes/${note.id}`,
      "PATCH",
      { bookmarked: !note.bookmarked },
      note.bookmarked ? "Bookmark removed." : "Note bookmarked.",
    );

  const courses = feed?.courses ?? [];
  const notes = feed?.notes ?? [];
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">PERSONAL WORKSPACE</span>
          <h1>My Notes & Bookmarks</h1>
          <p>Capture ideas and keep important learning resources close.</p>
        </div>
        <button
          className="btn primary"
          onClick={() => setDraft({ id: null, title: "", body: "", course: "" })}
        >
          <Plus size={17} /> New note
        </button>
      </div>
      <div className="notes-toolbar">
        <div className="search-field">
          <Search size={18} />
          <input
            aria-label="Search notes"
            placeholder="Search your notes..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="tabs compact-tabs">
          <button
            className={bookmarkedOnly ? "active" : ""}
            aria-pressed={bookmarkedOnly}
            onClick={() => setBookmarkedOnly(!bookmarkedOnly)}
          >
            Bookmarked
          </button>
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
      <div className="notes-layout">
        <aside className="card subjects-panel">
          <h3>Subjects</h3>
          {[
            { id: "all", label: "All notes" },
            { id: "none", label: "No course" },
            ...courses.map((course) => ({ id: course.id, label: course.code })),
          ].map((entry) => (
            <button
              key={entry.id}
              className={filter === entry.id ? "active" : ""}
              aria-pressed={filter === entry.id}
              onClick={() => setFilter(entry.id)}
            >
              <span>{entry.label}</span>
            </button>
          ))}
        </aside>
        <main className="notes-grid">
          {!feed && !error && <p role="status">Loading notes…</p>}
          {feed && !notes.length && (
            <div className="card learning-state">
              <p>
                {query || bookmarkedOnly || filter !== "all"
                  ? "No notes match these filters."
                  : "You have no notes yet. Choose New note to write your first one."}
              </p>
            </div>
          )}
          {notes.map((note, i) => (
            <article className={`note-card card note-${i % 3}`} key={note.id}>
              <div className="note-top">
                <Badge tone="neutral">{note.course_code ?? "No course"}</Badge>
                <div>
                  <button
                    className="icon-btn"
                    aria-label={note.bookmarked ? "Remove bookmark" : "Bookmark note"}
                    aria-pressed={note.bookmarked}
                    disabled={busy}
                    onClick={() => toggleBookmark(note)}
                  >
                    <Bookmark size={15} fill={note.bookmarked ? "currentColor" : "none"} />
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`Edit ${note.title}`}
                    onClick={() =>
                      setDraft({
                        id: note.id,
                        title: note.title,
                        body: note.body,
                        course: note.course_id ?? "",
                      })
                    }
                  >
                    <Pencil size={15} />
                  </button>
                </div>
              </div>
              <h2>{note.title}</h2>
              <p>{note.body}</p>
              <span>Edited {formatDate(note.updated_at)}</span>
            </article>
          ))}
        </main>
      </div>
      {draft && (
        <div className="modal-layer">
          <form className="note-editor card" onSubmit={save}>
            <div className="section-head">
              <div>
                <span className="eyebrow">{draft.id ? "EDIT NOTE" : "NEW NOTE"}</span>
                <h2>{draft.id ? "Edit your note" : "Capture an idea"}</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close editor"
                onClick={() => setDraft(null)}
              >
                <X size={18} />
              </button>
            </div>
            <input
              className="note-title-input"
              aria-label="Note title"
              autoFocus
              maxLength={200}
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              placeholder="Untitled note"
            />
            <select
              aria-label="Course"
              value={draft.course}
              onChange={(event) => setDraft({ ...draft, course: event.target.value })}
            >
              <option value="">No course</option>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.code} · {course.title}
                </option>
              ))}
            </select>
            <textarea
              aria-label="Note body"
              value={draft.body}
              onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              placeholder="Start writing your note..."
            />
            <div>
              {draft.id ? (
                <button type="button" className="btn secondary" disabled={busy} onClick={remove}>
                  Delete note
                </button>
              ) : (
                <span>Your notes are private to you.</span>
              )}
              <button className="btn primary" type="submit" disabled={busy}>
                Save note
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
