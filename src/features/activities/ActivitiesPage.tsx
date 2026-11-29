import { useState, type FormEvent } from "react";
import { ArrowLeft, ClipboardCheck, ExternalLink, Send } from "lucide-react";
import { api, ApiError, errorMessage } from "../../app/api";
import { Badge } from "../../components/ui/Badge";
import { toast } from "../../components/ui/Toast";
import { academicDate, activityStatus } from "../learning/academic";
import {
  checkFile,
  FILE_ACCEPT,
  formatBytes,
  submissionLabels,
  uploadToUrl,
} from "../learning/fileUtils";
import { DownloadFileButton } from "../learning/files";
import type { LearningCourse, StudentActivity } from "../learning/types";
import { QuizActivityView } from "../quizzes/QuizActivityView";
import { isQuiz } from "../quizzes/types";

const isFuture = (value: string | null | undefined) => !!value && Date.parse(value) > Date.now();
const filters = ["All", "Pending", "Submitted", "Graded", "Overdue", "Returned"];

export function ActivitiesPage({
  embedded = false,
  activities,
  courses,
  refresh,
  onSessionExpired,
}: {
  embedded?: boolean;
  activities: StudentActivity[];
  courses: LearningCourse[];
  refresh: () => void;
  onSessionExpired: () => void;
}) {
  const [filter, setFilter] = useState("All");
  const [selectedId, setSelectedId] = useState("");
  const selected = activities.find((item) => item.id === selectedId);
  const shown = activities.filter((item) => filter === "All" || activityStatus(item) === filter);
  const courseNames = new Map(courses.map((course) => [course.id, course.course_name]));
  if (selected)
    return (
      <div className={embedded ? "embedded-page" : "page"}>
        <button className="back-link" onClick={() => setSelectedId("")}>
          <ArrowLeft size={17} /> Back to activities
        </button>
        <ActivityDetails
          key={selected.id}
          activity={selected}
          courseName={courseNames.get(selected.course_id)}
          refresh={refresh}
          onSessionExpired={onSessionExpired}
        />
      </div>
    );
  return (
    <div className={embedded ? "embedded-page" : "page"}>
      <div className="page-heading">
        <div>
          <span className="eyebrow">ACADEMICS</span>
          {embedded ? <h2>Course activities</h2> : <h1>Activities &amp; Assessments</h1>}
          <p>View instructions, submit your work, and see activity results.</p>
        </div>
      </div>
      <div className="filter-bar">
        {filters.map((value) => (
          <button
            className={filter === value ? "active" : ""}
            key={value}
            onClick={() => setFilter(value)}
          >
            {value}
          </button>
        ))}
      </div>
      <section className="card learning-panel">
        {shown.map((item) => (
          <div className="learning-row" key={item.id}>
            <div>
              <strong>{item.title}</strong>
              <p>
                {courseNames.get(item.course_id)} · {item.max_points} points ·{" "}
                {academicDate(item.due_date)}
              </p>
            </div>
            <Badge tone={item.submission_id ? "submitted" : "neutral"}>
              {activityStatus(item)}
            </Badge>
            <button className="btn tertiary small" onClick={() => setSelectedId(item.id)}>
              Open activity
            </button>
          </div>
        ))}
        {!shown.length && <p>No matching activities.</p>}
      </section>
    </div>
  );
}

function ActivityDetails({
  activity,
  courseName,
  refresh,
  onSessionExpired,
}: {
  activity: StudentActivity;
  courseName?: string;
  refresh: () => void;
  onSessionExpired: () => void;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const type = activity.submission_type;
  const status = activityStatus(activity);
  const returned = activity.submission_status === "Returned";
  const revising = returned && isFuture(activity.revision_due_at);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !window.confirm(
        revising
          ? "Submit your revision? You can revise only once."
          : "Submit this response? Each activity accepts one submission.",
      )
    )
      return;
    const response = new FormData(event.currentTarget).get("response")?.toString().trim();
    const wantsText = type !== "file";
    const wantsFile = type !== "text";
    if (wantsText && !response) {
      setError("Enter your response before submitting.");
      return;
    }
    let mime = "";
    if (wantsFile) {
      if (!file) {
        setError("Attach a file before submitting.");
        return;
      }
      const checked = checkFile(file);
      if ("error" in checked) {
        setError(checked.error);
        return;
      }
      mime = checked.type;
    }
    setSaving(true);
    setError("");
    setProgress(null);
    try {
      const base = `/learning/courses/${activity.course_id}/activities/${activity.id}`;
      const body: {
        response?: string;
        file?: { path: string; name: string; size: number; type: string };
      } = {};
      if (wantsText) body.response = response;
      if (wantsFile && file) {
        const upload = await api<{ upload_url: string; path: string }>(`${base}/upload-url`, {
          method: "POST",
          body: { file_name: file.name, file_size: file.size, file_type: mime },
        });
        setProgress(0);
        await uploadToUrl(upload.upload_url, file, mime, setProgress);
        body.file = { path: upload.path, name: file.name, size: file.size, type: mime };
      }
      await api(`${base}/submit`, { method: "POST", body });
      setSaved(true);
      toast("Response submitted.");
      refresh();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else {
        const message =
          failure instanceof Error &&
          !(failure instanceof TypeError) &&
          !(failure instanceof ApiError)
            ? failure.message
            : errorMessage(failure);
        setError(message);
        toast(message, "error");
      }
      refresh();
    } finally {
      setSaving(false);
      setProgress(null);
    }
  }
  if (isQuiz(activity))
    return (
      <QuizActivityView
        activity={activity}
        courseName={courseName}
        refresh={refresh}
        onSessionExpired={onSessionExpired}
      />
    );
  return (
    <div className="activity-detail-grid">
      <section className="card activity-detail">
        <div className="activity-title-row">
          <div className="activity-type-icon">
            <ClipboardCheck size={23} />
          </div>
          <div>
            <span className="eyebrow">{courseName}</span>
            <h2>{activity.title}</h2>
          </div>
        </div>
        <div className="learning-row">
          <span>Due {academicDate(activity.due_date)}</span>
          <span>{activity.max_points} points</span>
          <span>Submit: {submissionLabels[type]}</span>
          <Badge tone={activity.submission_id ? "submitted" : "neutral"}>
            {saved && !activity.submission_id ? "Submitted" : status}
          </Badge>
        </div>
        <h3>Instructions</h3>
        <p className="learning-text">{activity.description}</p>
        {activity.material_url && (
          <a
            className="btn tertiary small"
            href={activity.material_url}
            target="_blank"
            rel="noreferrer"
          >
            Open learning material <ExternalLink size={15} />
          </a>
        )}
      </section>
      <aside className="card submission-card">
        <h3>Your submission</h3>
        {error && <p role="alert">{error}</p>}
        {activity.submission_id && (
          <>
            {returned && (
              <>
                <p>
                  <Badge tone="neutral">Returned for revision</Badge>
                </p>
                {activity.return_comment && (
                  <p className="learning-text">
                    <strong>Instructor comment</strong> {activity.return_comment}
                  </p>
                )}
                {activity.revision_due_at && (
                  <p>Revision due {academicDate(activity.revision_due_at)}</p>
                )}
                {!revising && <p role="status">The revision deadline has passed.</p>}
              </>
            )}
            {!returned && (activity.revision_count ?? 0) > 0 && (
              <p role="status">Revision submitted</p>
            )}
            <p>Submitted {academicDate(activity.submitted_at)}</p>
            {activity.submission_content && (
              <p className="learning-text">{activity.submission_content}</p>
            )}
            {activity.has_file && activity.file_name && (
              <div className="learning-row">
                <span>
                  {activity.file_name}
                  {activity.file_size !== null && ` (${formatBytes(activity.file_size)})`}
                </span>
                <DownloadFileButton
                  fileName={activity.file_name}
                  path={`/learning/courses/${activity.course_id}/activities/${activity.id}/submissions/${activity.submission_id}/file`}
                  onSessionExpired={onSessionExpired}
                />
              </div>
            )}
            {activity.score !== null && (
              <>
                <strong>
                  {activity.score}/{activity.max_points}
                </strong>
                <p className="learning-text">{activity.feedback}</p>
                <p>Graded {academicDate(activity.graded_at)}</p>
              </>
            )}
          </>
        )}
        {revising || (!activity.submission_id && !saved && status === "Pending") ? (
          <form className="learning-form" onSubmit={submit}>
            {type !== "file" && (
              <label>
                Response
                <textarea
                  name="response"
                  aria-label="Response"
                  required
                  maxLength={10000}
                  rows={5}
                  defaultValue={revising ? (activity.submission_content ?? "") : ""}
                />
              </label>
            )}
            {type !== "text" && (
              <label>
                Attach file
                <input
                  type="file"
                  name="file"
                  aria-label="Attach file"
                  accept={FILE_ACCEPT}
                  disabled={saving}
                  onChange={(event) => {
                    const chosen = event.target.files?.[0] ?? null;
                    setFile(chosen);
                    const checked = chosen ? checkFile(chosen) : null;
                    setError(checked && "error" in checked ? checked.error : "");
                  }}
                />
                <small>
                  {file
                    ? `${file.name} (${formatBytes(file.size)})`
                    : "PDF, DOCX, ZIP or image, up to 20 MB."}
                </small>
              </label>
            )}
            {progress !== null && (
              <progress value={progress} max={100} aria-label="Upload progress">
                {progress}%
              </progress>
            )}
            <button className="btn primary full" disabled={saving}>
              <Send size={16} />{" "}
              {saving
                ? progress !== null
                  ? `Uploading ${progress}%…`
                  : "Submitting…"
                : revising
                  ? "Submit revision"
                  : "Submit response"}
            </button>
          </form>
        ) : (
          !activity.submission_id &&
          !saved && (
            <p>{status === "Overdue" ? "The deadline has passed." : "This activity is closed."}</p>
          )
        )}
      </aside>
    </div>
  );
}
