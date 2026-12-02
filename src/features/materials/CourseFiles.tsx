import { useState, type FormEvent } from "react";
import { Download, Presentation } from "lucide-react";
import { ApiError, errorMessage } from "../../app/api";
import { toast } from "../../components/ui/Toast";
import { useLearning } from "../learning/useLearning";
import { FeedStatus } from "../learning/FeedStatus";
import { academicDate } from "../learning/academic";

type CourseFile = {
  id: string;
  course_id: string;
  title: string;
  file_name: string;
  created_at: string;
};

const presentationType =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export function CourseFiles({
  courseId,
  courseCode,
  canUpload = false,
  onSessionExpired,
  empty,
}: {
  courseId?: string;
  courseCode?: (id: string) => string | undefined;
  canUpload?: boolean;
  onSessionExpired: () => void;
  empty?: string;
}) {
  const path = courseId ? `/materials/?${new URLSearchParams({ courseId })}` : "/materials/";
  const { data, error, refresh } = useLearning<CourseFile[]>(path, onSessionExpired);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const title = String(values.get("title") ?? "").trim();
    const file = values.get("file");
    if (
      !title ||
      !(file instanceof File) ||
      !/\.pptx$/i.test(file.name) ||
      !file.size ||
      file.size > 20 * 1024 * 1024
    ) {
      setFailure("Enter a lesson title and choose a .pptx file up to 20 MB.");
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      const params = new URLSearchParams({ title, filename: file.name });
      const response = await fetch(`/api/materials/courses/${courseId}?${params}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": presentationType, "X-LMS-Request": "1" },
        body: file,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new ApiError(
          response.status,
          data?.error ?? "The presentation could not be uploaded.",
        );
      }
      form.reset();
      refresh();
      toast("PowerPoint uploaded.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {canUpload && courseId && (
        <form className="learning-form" onSubmit={upload}>
          <label>
            Lesson title
            <input name="title" maxLength={160} required />
          </label>
          <label>
            PowerPoint file
            <input name="file" type="file" accept={`.pptx,${presentationType}`} required />
            <small>.pptx files up to 20 MB</small>
          </label>
          {failure && <p role="alert">{failure}</p>}
          <button className="btn primary small" disabled={busy}>
            {busy ? "Uploading…" : "Upload PowerPoint"}
          </button>
        </form>
      )}
      {!data && <FeedStatus error={error} refresh={refresh} />}
      {data?.map((file) => {
        const code = courseCode?.(file.course_id);
        return (
          <div className="learning-row course-material-row" key={file.id}>
            <span className="activity-type-icon">
              <Presentation size={20} aria-hidden="true" />
            </span>
            <div>
              <strong>{file.title}</strong>
              <p>
                {code ? `${code} · ` : ""}
                {file.file_name} · Added {academicDate(file.created_at)}
              </p>
            </div>
            <a className="btn secondary small" href={`/api/materials/${file.id}/download`}>
              Download PowerPoint <Download size={15} />
            </a>
          </div>
        );
      })}
      {data?.length === 0 && empty && <p>{empty}</p>}
    </>
  );
}
