import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { api, ApiError, errorMessage } from "../../app/api";
import { Badge } from "../../components/ui/Badge";
import { toast } from "../../components/ui/Toast";
import type { Term } from "./types";

const day = (value: string) => value.slice(0, 10);
const show = (value: string) =>
  new Date(`${day(value)}T00:00:00Z`).toLocaleDateString(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  });

export function AdminTerms({
  terms,
  loading,
  error,
  onChanged,
  onRetry,
  onSessionExpired,
}: {
  terms?: Term[];
  loading: boolean;
  error: string;
  onChanged: () => void;
  onRetry: () => void;
  onSessionExpired: () => void;
}) {
  const [editing, setEditing] = useState<Term | "new">();
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  function fail(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
    else return errorMessage(failure);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const body = {
      name: String(values.get("name") ?? "").trim(),
      starts_on: String(values.get("starts_on") ?? ""),
      ends_on: String(values.get("ends_on") ?? ""),
    };
    if (body.ends_on < body.starts_on) {
      setFormError("The end date must be on or after the start date.");
      return;
    }
    const term = editing;
    setSaving(true);
    setFormError("");
    try {
      await api(`/admin/terms${term && term !== "new" ? `/${term.id}` : ""}`, {
        method: term && term !== "new" ? "PUT" : "POST",
        body,
      });
      toast(term && term !== "new" ? "Term updated." : "Term added.");
      setEditing(undefined);
      onChanged();
    } catch (failure) {
      const message = fail(failure);
      if (message) {
        setFormError(message);
        toast(message, "error");
      }
    } finally {
      setSaving(false);
    }
  }

  async function makeCurrent(term: Term) {
    if (!window.confirm(`Set ${term.name} as the current term?`)) return;
    setSaving(true);
    try {
      await api(`/admin/terms/${term.id}/current`, { method: "POST" });
      toast(`${term.name} is now the current term.`);
      onChanged();
    } catch (failure) {
      const message = fail(failure);
      if (message) toast(message, "error");
    } finally {
      setSaving(false);
    }
  }

  const term = editing && editing !== "new" ? editing : undefined;
  return (
    <section className="card admin-table">
      <div className="section-head">
        <div>
          <h2>Terms</h2>
          <p>Define academic terms and choose which one is current.</p>
        </div>
        <button
          className="btn primary small"
          disabled={saving}
          onClick={() => {
            setFormError("");
            setEditing("new");
          }}
        >
          <Plus size={16} /> Add term
        </button>
      </div>
      {editing && (
        <form
          className="admin-inline-form"
          key={term?.id ?? "new"}
          onSubmit={submit}
          aria-label={term ? "Edit term" : "Add term"}
        >
          <label>
            Term name
            <input
              name="name"
              aria-label="Term name"
              required
              maxLength={80}
              defaultValue={term?.name}
            />
          </label>
          <label>
            Starts on
            <input
              name="starts_on"
              aria-label="Starts on"
              type="date"
              required
              defaultValue={term ? day(term.starts_on) : ""}
            />
          </label>
          <label>
            Ends on
            <input
              name="ends_on"
              aria-label="Ends on"
              type="date"
              required
              defaultValue={term ? day(term.ends_on) : ""}
            />
          </label>
          <div className="admin-inline-actions">
            <button
              type="button"
              className="btn secondary"
              disabled={saving}
              onClick={() => setEditing(undefined)}
            >
              Cancel
            </button>
            <button className="btn primary" disabled={saving}>
              {saving ? "Saving…" : "Save term"}
            </button>
          </div>
          {formError && (
            <p className="admin-error" role="alert">
              {formError}
            </p>
          )}
        </form>
      )}
      {loading && (
        <p className="admin-message" role="status">
          Loading terms…
        </p>
      )}
      {error && (
        <p className="admin-message">
          <span className="admin-error" role="alert">
            {error}
          </span>{" "}
          <button className="text-btn" onClick={onRetry}>
            Retry
          </button>
        </p>
      )}
      {terms && terms.length > 0 && (
        <div className="admin-scroll">
          <table className="admin-data-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Dates</th>
                <th scope="col">Status</th>
                <th scope="col">Courses</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {terms.map((item) => (
                <tr key={item.id}>
                  <th scope="row">{item.name}</th>
                  <td>
                    {show(item.starts_on)} – {show(item.ends_on)}
                  </td>
                  <td>{item.is_current ? <Badge tone="submitted">Current</Badge> : "—"}</td>
                  <td>{item.course_count}</td>
                  <td className="admin-row-actions">
                    <button
                      className="btn secondary small"
                      aria-label={`Edit term ${item.name}`}
                      disabled={saving}
                      onClick={() => {
                        setFormError("");
                        setEditing(item);
                      }}
                    >
                      Edit
                    </button>
                    {!item.is_current && (
                      <button
                        className="btn secondary small"
                        aria-label={`Set ${item.name} as current`}
                        disabled={saving}
                        onClick={() => void makeCurrent(item)}
                      >
                        Set as current
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {terms && !terms.length && !loading && !error && (
        <p className="admin-message">No terms yet. Add one to group courses.</p>
      )}
    </section>
  );
}
