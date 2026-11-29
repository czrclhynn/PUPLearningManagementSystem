import { useState, type ChangeEvent } from "react";
import { api, ApiError, errorMessage } from "../../app/api";
import { toast } from "../../components/ui/Toast";
import type { ImportResult } from "./types";

const MAX_BYTES = 1024 * 1024;

type Kind = {
  title: string;
  path: string;
  header: string;
  sample: string;
  file: string;
  note: string;
};

const kinds: Kind[] = [
  {
    title: "Students",
    path: "/admin/import/students",
    header: "name,email,password",
    sample: "Juan Dela Cruz,juan@example.com,a-long-password-12",
    file: "students-template.csv",
    note: "Passwords must be 12 to 128 characters.",
  },
  {
    title: "Enrollments",
    path: "/admin/import/enrollments",
    header: "email,course_code",
    sample: "juan@example.com,CS101",
    file: "enrollments-template.csv",
    note: "Students and courses must already exist.",
  },
];

export function AdminImport({
  onImported,
  onSessionExpired,
}: {
  onImported: () => void;
  onSessionExpired: () => void;
}) {
  return (
    <section className="card admin-table">
      <div className="section-head">
        <div>
          <h2>Bulk import</h2>
          <p>Create students or enroll them in courses from a CSV file (up to 1 MB, 2000 rows).</p>
        </div>
      </div>
      <div className="admin-import-grid">
        {kinds.map((kind) => (
          <ImportCard
            key={kind.title}
            kind={kind}
            onImported={onImported}
            onSessionExpired={onSessionExpired}
          />
        ))}
      </div>
    </section>
  );
}

function ImportCard({
  kind,
  onImported,
  onSessionExpired,
}: {
  kind: Kind;
  onImported: () => void;
  onSessionExpired: () => void;
}) {
  const [csv, setCsv] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ data: ImportResult; dryRun: boolean }>();
  const [fileKey, setFileKey] = useState(0);
  const template = `data:text/csv;charset=utf-8,${encodeURIComponent(`${kind.header}\n${kind.sample}\n`)}`;

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError("That file is larger than 1 MB.");
      toast("That file is larger than 1 MB.", "error");
      setFileKey((value) => value + 1);
      return;
    }
    try {
      setCsv(await file.text());
      setError("");
      setResult(undefined);
    } catch {
      setError("The file could not be read.");
      toast("The file could not be read.", "error");
    }
  }

  async function run(dryRun: boolean) {
    if (!csv.trim()) {
      setError("Choose a CSV file or paste CSV data first.");
      return;
    }
    if (new Blob([csv]).size > MAX_BYTES) {
      setError("The CSV data is larger than 1 MB.");
      return;
    }
    if (!dryRun && !window.confirm(`Import ${kind.title.toLowerCase()} now?`)) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<ImportResult>(kind.path, {
        method: "POST",
        body: dryRun ? { csv, dry_run: true } : { csv },
      });
      setResult({ data, dryRun });
      if (dryRun) toast(`Preview ready: ${data.created} would be created.`);
      else {
        toast(`Imported ${data.created} ${kind.title.toLowerCase()}.`);
        onImported();
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else {
        const message = errorMessage(failure);
        setError(message);
        toast(message, "error");
      }
    } finally {
      setBusy(false);
    }
  }

  const id = kind.title.toLowerCase();
  return (
    <article className="learning-panel admin-import-card" aria-labelledby={`import-${id}`}>
      <h3 id={`import-${id}`}>{kind.title}</h3>
      <p className="admin-help">
        Expected header: <code>{kind.header}</code>. {kind.note}
      </p>
      <a className="text-btn" href={template} download={kind.file}>
        Download template
      </a>
      <label className="learning-field">
        CSV file
        <input
          key={fileKey}
          type="file"
          accept=".csv,text/csv"
          aria-label="CSV file"
          onChange={(event) => void pick(event)}
        />
      </label>
      <label className="learning-field">
        CSV data
        <textarea
          aria-label="CSV data"
          rows={5}
          value={csv}
          placeholder={`${kind.header}\n${kind.sample}`}
          onChange={(event) => {
            setCsv(event.target.value);
            setResult(undefined);
          }}
        />
      </label>
      <div className="learning-actions">
        <button className="btn secondary" disabled={busy} onClick={() => void run(true)}>
          Preview (dry run)
        </button>
        <button className="btn primary" disabled={busy} onClick={() => void run(false)}>
          {busy ? "Working…" : "Import"}
        </button>
      </div>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {result && <ImportOutcome {...result} />}
    </article>
  );
}

function ImportOutcome({ data, dryRun }: { data: ImportResult; dryRun: boolean }) {
  return (
    <div className="admin-import-result" role="status">
      <p>
        <strong>{data.created}</strong> {dryRun ? "would be created" : "created"} ·{" "}
        {data.skipped.length} skipped · {data.errors.length} errors
      </p>
      {data.skipped.length > 0 && (
        <table className="admin-data-table">
          <caption>Skipped rows</caption>
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">Email</th>
              <th scope="col">Reason</th>
            </tr>
          </thead>
          <tbody>
            {data.skipped.map((item) => (
              <tr key={`${item.row}-${item.email}`}>
                <td>{item.row}</td>
                <td>{item.email}</td>
                <td>{item.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.errors.length > 0 && (
        <table className="admin-data-table">
          <caption>Errors</caption>
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">Reason</th>
            </tr>
          </thead>
          <tbody>
            {data.errors.map((item) => (
              <tr key={`${item.row}-${item.reason}`}>
                <td>{item.row}</td>
                <td>{item.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
