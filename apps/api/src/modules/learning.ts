import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { randomUUID } from "node:crypto";
import {
  ALLOWED_FILE_TYPES,
  FILE_PATH_PATTERN,
  MAX_FILE_BYTES,
  StorageError,
  createDownloadUrl,
  createUploadUrl,
  deleteObject,
  deleteObjects,
  getObjectInfo,
  listObjects,
  matchesSignature,
  readObjectHead,
  storageConfigured,
} from "../storage.js";
import { ensureCategories, recordGrade } from "../grading.js";
import { currentUser, reject, type User } from "./auth.js";
import { notifyCourseStudents, notifyUsers } from "./notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    learningUser: User | null;
  }
}

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const object = (properties: object, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const courseParams = object({ id: uuid }, ["id"]);
const activityParams = object({ id: uuid, activityId: uuid }, ["id", "activityId"]);
const gradeParams = object({ id: uuid, activityId: uuid, submissionId: uuid }, [
  "id",
  "activityId",
  "submissionId",
]);
const activityBody = object(
  {
    title: { type: "string", maxLength: 160, pattern: "\\S" },
    description: { type: "string", maxLength: 5000, pattern: "\\S" },
    due_date: {
      type: "string",
      maxLength: 40,
      pattern: "^\\d{4}-\\d{2}-\\d{2}T.*(?:Z|[+-]\\d{2}:\\d{2})$",
    },
    max_points: { type: "number", minimum: 0.01, maximum: 99999.99 },
    material_url: { type: "string", maxLength: 2000 },
    submission_type: { type: "string", enum: ["text", "file", "both"] },
    kind: { type: "string", enum: ["assignment", "quiz"] },
    time_limit_minutes: {
      anyOf: [{ type: "integer", minimum: 1, maximum: 600 }, { type: "null" }],
    },
    attempts_allowed: { type: "integer", minimum: 1, maximum: 10 },
    category_id: { anyOf: [uuid, { type: "null" }] },
  },
  ["title", "description", "due_date", "max_points"],
);
const returnBody = object(
  {
    comment: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
    revision_due_at: {
      type: "string",
      maxLength: 40,
      pattern: "^\\d{4}-\\d{2}-\\d{2}T.*(?:Z|[+-]\\d{2}:\\d{2})$",
    },
  },
  ["comment", "revision_due_at"],
);
const versionParams = object(
  {
    id: uuid,
    activityId: uuid,
    submissionId: uuid,
    versionNo: { type: "string", pattern: "^[1-9][0-9]{0,5}$" },
  },
  ["id", "activityId", "submissionId", "versionNo"],
);
type CourseParams = { id: string };
type ActivityParams = CourseParams & { activityId: string };
type ActivityInput = {
  title: string;
  description: string;
  due_date: string;
  max_points: number;
  material_url?: string;
  submission_type?: "text" | "file" | "both";
  kind?: "assignment" | "quiz";
  time_limit_minutes?: number | null;
  attempts_allowed?: number;
  category_id?: string | null;
};
type PriorActivity = {
  kind: "assignment" | "quiz";
  time_limit_minutes: number | null;
  attempts_allowed: number;
  category_id: string | null;
  max_points: number;
};
type FileInput = { path: string; name: string; size: number; type: string };
type SubmitInput = { response?: string; file?: FileInput };
type SubmissionType = "text" | "file" | "both";

const fileTypeEnum = { type: "string", enum: [...ALLOWED_FILE_TYPES] };
const uploadBody = object(
  {
    file_name: { type: "string", minLength: 1, maxLength: 255 },
    file_size: { type: "integer", minimum: 1, maximum: MAX_FILE_BYTES },
    file_type: fileTypeEnum,
  },
  ["file_name", "file_size", "file_type"],
);
const submitBody = {
  type: "object",
  properties: {
    response: { type: "string", minLength: 1, maxLength: 10000, pattern: "\\S" },
    file: object(
      {
        path: { type: "string", maxLength: 300, pattern: FILE_PATH_PATTERN },
        name: { type: "string", minLength: 1, maxLength: 255 },
        size: { type: "integer", minimum: 1, maximum: MAX_FILE_BYTES },
        type: fileTypeEnum,
      },
      ["path", "name", "size", "type"],
    ),
  },
  minProperties: 1,
  additionalProperties: false,
};
const storageOff = "File uploads are not configured.";
const storageDown = "File storage is currently unavailable. Try again shortly.";
const unverified = "The uploaded file could not be verified.";
const cannotReturn = "This submission cannot be returned for revision right now.";
const kindLocked = "The activity type cannot change after students have submitted or started it.";
const quizOnly = "Use the quiz to submit this activity.";

function safeFileName(name: string) {
  const safe = name
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 120);
  return safe.replace(/^_+|_+$/g, "") || "file";
}

const maxUploads = 10;
const uploadWindowMs = 10 * 60000;
const maxUploadEntries = 10000;
const typeExtensions: Record<string, string[]> = {
  "application/pdf": ["pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/zip": ["zip"],
  "application/x-zip-compressed": ["zip"],
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
};

/** Display name derived from the stored path, with an extension that matches the verified type. */
function serverFileName(path: string, type: string) {
  const last = path.slice(path.lastIndexOf("/") + 1);
  const name = last.slice(37) || "file";
  const allowed = typeExtensions[type] ?? [];
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (allowed.includes(ext)) return name;
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${stem.replace(/\.+$/, "") || "file"}.${allowed[0] ?? "bin"}`;
}

function submissionShapeValid(type: SubmissionType, body: SubmitInput) {
  const hasText = body.response !== undefined;
  const hasFile = body.file !== undefined;
  if (type === "text") return hasText && !hasFile;
  if (type === "file") return hasFile && !hasText;
  return hasText && hasFile;
}

const details = `c.id, c.course_code, c.course_name, c.description, c.status, u.name AS instructor_name,
  c.term_id, (SELECT t.name FROM lms.terms t WHERE t.id = c.term_id) AS term_name`;
const feedQuery = object(
  {
    termId: {
      type: "string",
      pattern: "^(all|[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$",
    },
  },
  [],
);
const feedOptions = { schema: { querystring: feedQuery } };
type FeedQuery = { termId?: string };
const termFilter = " AND ($2::uuid IS NULL OR c.term_id = $2::uuid)";
const activityColumns = `a.id, a.course_id, a.title, a.description, a.due_date, a.created_at, a.updated_at, a.max_points::float8 AS max_points, a.material_url, a.status, a.submission_type,
  a.kind, a.time_limit_minutes, a.attempts_allowed, a.category_id,
  (SELECT gc.name FROM lms.grade_categories gc WHERE gc.id = a.category_id) AS category_name`;
const submissionColumns = `s.id AS submission_id, s.student_id, s.submission_content,
  s.submitted_at, s.status AS submission_status,
  s.returned_at, s.return_comment, s.revision_due_at, s.revision_count,
  s.file_name, s.file_size, s.file_type, (s.file_reference IS NOT NULL) AS has_file, g.grade::float8 AS score, g.feedback, g.graded_at`;
// Student view: score and feedback stay hidden while a revision is open or a resubmission awaits regrading.
const studentHidden = `((s.status = 'Returned' AND (s.revision_due_at IS NULL OR s.revision_due_at > clock_timestamp()))
  OR (s.revision_count = 1 AND s.status = 'Submitted' AND g.updated_at < s.submitted_at))`;
const studentSubmissionColumns = submissionColumns
  .replace(
    "g.grade::float8 AS score",
    `CASE WHEN ${studentHidden} THEN NULL ELSE g.grade::float8 END AS score`,
  )
  .replace("g.feedback,", `CASE WHEN ${studentHidden} THEN NULL ELSE g.feedback END AS feedback,`);
const studentCourses = `FROM lms.enrollments e JOIN lms.courses c ON c.id = e.course_id
  JOIN lms.users u ON u.id = c.instructor_id
  WHERE e.student_id = $1 AND e.status = 'Active' AND c.status = 'Active'`;

// Serialises submit against upload cleanup for one student and activity.
async function lockSubmission(db: PoolClient, studentId: string, activityId: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `submission:${studentId}:${activityId}`.toLowerCase(),
  ]);
}

function inaccessible(reply: FastifyReply) {
  return reject(reply, 404, "This record is unavailable in your workspace.");
}

async function availableCourse(db: PoolClient, id: string, user: User) {
  const locked = await db.query(
    "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
    [user.id],
  );
  if (!locked.rowCount) return false;
  const course = await db.query(
    `SELECT 1 FROM lms.courses WHERE id = $1 AND status = 'Active'
     AND ($2 <> 'Instructor' OR instructor_id = $3) FOR SHARE`,
    [id, user.role, user.id],
  );
  if (!course.rowCount) return false;
  if (user.role === "Instructor") return true;
  const enrollment = await db.query(
    "SELECT 1 FROM lms.enrollments WHERE course_id = $1 AND student_id = $2 AND status = 'Active' FOR SHARE",
    [id, user.id],
  );
  return !!enrollment.rowCount;
}

export function registerLearning(app: FastifyInstance, pool: Pool) {
  app.register(
    async (learning) => {
      const uploads = new Map<string, { count: number; reset: number }>();
      const sweep = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of uploads) if (entry.reset <= now) uploads.delete(key);
      }, 60000).unref();
      learning.addHook("onClose", async () => clearInterval(sweep));
      // Returns false once a student has used up the upload-url attempts for an activity.
      const allowUpload = (key: string) => {
        const now = Date.now();
        const entry = uploads.get(key);
        const live = entry && entry.reset > now ? entry : undefined;
        if (live && live.count >= maxUploads) return false;
        // Re-insert so Map order tracks recency; evict the least recently active key at the cap.
        uploads.delete(key);
        if (!live && uploads.size >= maxUploadEntries) {
          const oldest = uploads.keys().next();
          if (!oldest.done) uploads.delete(oldest.value);
        }
        uploads.set(key, {
          count: (live?.count ?? 0) + 1,
          reset: live?.reset ?? now + uploadWindowMs,
        });
        return true;
      };
      // Deletes an upload that will never be referenced, unless a submission already uses it.
      // Runs under the per-(student, activity) submission lock, so it cannot race a submit.
      // A path referenced by a submission or a submission version is never deleted.
      const discard = async (path: string) => {
        const [, activityId, studentId] = path.split("/");
        if (!activityId || !studentId) return;
        try {
          await transaction(pool, async (db) => {
            await lockSubmission(db, studentId, activityId);
            const used = await db.query(
              `SELECT 1 FROM lms.submissions WHERE file_reference = $1
               UNION ALL SELECT 1 FROM lms.submission_versions WHERE file_reference = $1`,
              [path],
            );
            if (used.rowCount) return;
            await deleteObject(path);
          });
        } catch (error) {
          if (error instanceof StorageError) throw error;
        }
      };

      learning.decorateRequest("learningUser", null);
      learning.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.learningUser = user;
      });

      learning.get<{ Querystring: FeedQuery }>("/", feedOptions, async (request, reply) => {
        const { id, role } = request.learningUser!;
        const termId =
          request.query.termId && request.query.termId !== "all" ? request.query.termId : null;
        if (role === "Instructor") {
          const { rows } = await pool.query(
            `
          SELECT ${details},
            (SELECT count(*)::int FROM lms.enrollments e JOIN lms.users student ON e.student_id = student.id
             WHERE e.course_id = c.id AND e.status = 'Active' AND student.status = 'Active') AS enrolled,
            (SELECT count(*)::int FROM lms.activities a
             WHERE a.course_id = c.id AND a.status = 'Active') AS activity_count,
            (SELECT count(*)::int FROM lms.submissions s
             LEFT JOIN lms.grades g ON g.activity_id = s.activity_id AND g.student_id = s.student_id
             WHERE s.course_id = c.id AND g.id IS NULL) AS review_count
          FROM lms.courses c JOIN lms.users u ON u.id = c.instructor_id
          WHERE c.instructor_id = $1${termFilter} ORDER BY c.course_code`,
            [id, termId],
          );
          return { courses: rows };
        }
        if (role !== "Student")
          return reject(reply, 403, "A student or instructor account is required.");
        return transaction(pool, async (db) => {
          await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
          const courses = await db.query(
            `SELECT ${details} ${studentCourses}${termFilter} ORDER BY c.course_code`,
            [id, termId],
          );
          const activities = await db.query(
            `
          SELECT ${activityColumns}, ${studentSubmissionColumns}
          FROM lms.activities a
          LEFT JOIN lms.submissions s ON s.activity_id = a.id AND s.student_id = $1
          LEFT JOIN lms.grades g ON g.activity_id = s.activity_id AND g.student_id = s.student_id
          WHERE a.course_id IN (SELECT c.id ${studentCourses}${termFilter})
            AND (a.status = 'Active' OR s.id IS NOT NULL)
          ORDER BY a.due_date NULLS LAST, a.created_at, a.id`,
            [id, termId],
          );
          return { courses: courses.rows, activities: activities.rows };
        });
      });

      learning.get<{ Params: CourseParams }>(
        "/courses/:id",
        { schema: { params: courseParams } },
        async (request, reply) => {
          const user = request.learningUser!;
          if (user.role === "Student") return reject(reply, 403, "Staff access is required.");
          const result = await transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const id = request.params.id;
            const course = await db.query(
              `
          SELECT ${details} FROM lms.courses c JOIN lms.users u ON u.id = c.instructor_id
          WHERE c.id = $1 AND ($2 = 'Administrator' OR c.instructor_id = $3)`,
              [id, user.role, user.id],
            );
            if (!course.rowCount) return null;
            const roster = await db.query(
              `
          SELECT e.student_id, u.name AS student_name, e.enrollment_date, e.status,
                 u.status AS student_status
          FROM lms.enrollments e JOIN lms.users u ON u.id = e.student_id
          WHERE e.course_id = $1 ORDER BY lower(u.name), u.id`,
              [id],
            );
            const activities = await db.query(
              `
          SELECT ${activityColumns} FROM lms.activities a
          WHERE a.course_id = $1 ORDER BY a.due_date NULLS LAST, a.created_at, a.id`,
              [id],
            );
            const submissions = await db.query(
              `
          SELECT s.activity_id, ${submissionColumns}, grader.name AS graded_by
          FROM lms.submissions s LEFT JOIN lms.grades g ON g.activity_id = s.activity_id AND g.student_id = s.student_id
          LEFT JOIN lms.users grader ON grader.id = g.instructor_id
          WHERE s.course_id = $1 ORDER BY s.submitted_at, s.id`,
              [id],
            );
            const versions = await db.query<{ submission_id: string }>(
              `SELECT v.submission_id, v.version_no, v.submitted_at,
                      (v.file_reference IS NOT NULL) AS has_file, v.file_name, v.return_comment
               FROM lms.submission_versions v JOIN lms.submissions s ON s.id = v.submission_id
               WHERE s.course_id = $1 ORDER BY v.submission_id, v.version_no`,
              [id],
            );
            const grouped = new Map<string, object[]>();
            for (const { submission_id, ...rest } of versions.rows) {
              const list = grouped.get(submission_id) ?? [];
              list.push(rest);
              grouped.set(submission_id, list);
            }
            return {
              course: course.rows[0],
              roster: roster.rows,
              activities: activities.rows,
              submissions: submissions.rows.map((row: { submission_id: string }) => ({
                ...row,
                versions: grouped.get(row.submission_id) ?? [],
              })),
            };
          });
          return result ?? inaccessible(reply);
        },
      );

      learning.register(async (instructor) => {
        instructor.addHook("onRequest", async (request, reply) => {
          if (request.learningUser?.role !== "Instructor")
            return reject(reply, 403, "Instructor access is required.");
        });
        instructor.post<{ Params: CourseParams; Body: ActivityInput }>(
          "/courses/:id/activities",
          { schema: { params: courseParams, body: activityBody } },
          async (request, reply) =>
            saveActivity(pool, request.learningUser!, request.params.id, request.body, reply),
        );
        instructor.put<{ Params: ActivityParams; Body: ActivityInput }>(
          "/courses/:id/activities/:activityId",
          { schema: { params: activityParams, body: activityBody } },
          async (request, reply) =>
            saveActivity(
              pool,
              request.learningUser!,
              request.params.id,
              request.body,
              reply,
              request.params.activityId,
            ),
        );
        instructor.patch<{ Params: ActivityParams; Body: { status: "Active" | "Inactive" } }>(
          "/courses/:id/activities/:activityId",
          {
            schema: {
              params: activityParams,
              body: object({ status: { type: "string", enum: ["Active", "Inactive"] } }, [
                "status",
              ]),
            },
          },
          async (request, reply) => {
            const { id, activityId } = request.params;
            const changed = await transaction(pool, async (db) => {
              if (!(await availableCourse(db, id, request.learningUser!))) return false;
              const result = await db.query(
                "UPDATE lms.activities SET status = $1, updated_at = now() WHERE id = $2 AND course_id = $3",
                [request.body.status, activityId, id],
              );
              return !!result.rowCount;
            });
            return changed ? reply.code(204).send() : inaccessible(reply);
          },
        );
        instructor.put<{
          Params: ActivityParams & { submissionId: string };
          Body: { score: number; feedback: string };
        }>(
          "/courses/:id/activities/:activityId/submissions/:submissionId/grade",
          {
            schema: {
              params: gradeParams,
              body: object(
                {
                  score: { type: "number", minimum: 0, maximum: 99999.99 },
                  feedback: { type: "string", maxLength: 5000 },
                },
                ["score", "feedback"],
              ),
            },
          },
          async (request, reply) => {
            const { id, activityId, submissionId } = request.params;
            const { score, feedback } = request.body;
            const user = request.learningUser!;
            const result = await transaction(pool, async (db) => {
              if (!(await availableCourse(db, id, user))) return "missing";
              const activity = await db.query<{
                max_points: number;
                title: string;
                kind: string;
              }>(
                `SELECT max_points::float8, title, kind FROM lms.activities
                 WHERE id = $1 AND course_id = $2 AND status = 'Active' FOR UPDATE`,
                [activityId, id],
              );
              if (!activity.rows[0]) return "missing";
              const updated = await db.query<{ student_id: string; status: string }>(
                `SELECT student_id,
                        CASE WHEN status = 'Returned' AND revision_due_at <= clock_timestamp()
                             THEN 'Expired' ELSE status END AS status
                 FROM lms.submissions WHERE id = $1 AND activity_id = $2 AND course_id = $3`,
                [submissionId, activityId, id],
              );
              if (!updated.rows[0]) return "missing";
              const enrolled = await db.query(
                `SELECT 1 FROM lms.enrollments
                 WHERE student_id = $1 AND course_id = $2 AND status = 'Active' FOR SHARE`,
                [updated.rows[0].student_id, id],
              );
              if (!enrolled.rowCount) return "missing";
              if (activity.rows[0].kind === "quiz") return "quiz";
              if (updated.rows[0].status === "Returned") return "returned";
              if (score > activity.rows[0].max_points || score !== Number(score.toFixed(2)))
                return "score";
              await recordGrade(db, {
                courseId: id,
                activityId,
                studentId: updated.rows[0].student_id,
                instructorId: user.id,
                grade: score,
                feedback,
                changedBy: user.id,
              });
              await db.query("UPDATE lms.submissions SET status = 'Graded' WHERE id = $1", [
                submissionId,
              ]);
              await notifyUsers(db, [updated.rows[0].student_id], {
                kind: "grade",
                title: "Your work has been graded",
                body: activity.rows[0].title,
                link: "/grades",
                payload: { course_id: id, activity_id: activityId },
              });
              return "saved";
            });
            if (result === "score")
              return reject(
                reply,
                422,
                "Enter a score from zero to the activity maximum, with up to two decimal places.",
              );
            if (result === "quiz")
              return reject(reply, 422, "Quiz scores come from attempts. Use quiz review instead.");
            if (result === "returned")
              return reject(reply, 409, "This submission is waiting for the student's revision.");
            return result === "saved" ? reply.code(204).send() : inaccessible(reply);
          },
        );
        instructor.post<{
          Params: ActivityParams & { submissionId: string };
          Body: { comment: string; revision_due_at: string };
        }>(
          "/courses/:id/activities/:activityId/submissions/:submissionId/return",
          { schema: { params: gradeParams, body: returnBody } },
          async (request, reply) => {
            const { id, activityId, submissionId } = request.params;
            const user = request.learningUser!;
            const due = new Date(request.body.revision_due_at);
            const now = Date.now();
            if (
              !Number.isFinite(due.getTime()) ||
              due.getTime() <= now ||
              due.getTime() > now + 60 * 24 * 3600 * 1000
            )
              return reject(
                reply,
                422,
                "Choose a revision deadline in the future, within 60 days from now.",
              );
            const result = await transaction(pool, async (db) => {
              // Same lock order as submit: advisory lock first, then course, then the row.
              const owner = await db.query<{ student_id: string }>(
                "SELECT student_id FROM lms.submissions WHERE id = $1 AND activity_id = $2 AND course_id = $3",
                [submissionId, activityId, id],
              );
              if (!owner.rows[0]) return "missing";
              await lockSubmission(db, owner.rows[0].student_id, activityId);
              if (!(await availableCourse(db, id, user))) return "missing";
              const found = await db.query<{
                student_id: string;
                status: string;
                revision_count: number;
                kind: string;
              }>(
                `SELECT s.student_id, s.status, s.revision_count, a.kind
                 FROM lms.submissions s JOIN lms.activities a ON a.id = s.activity_id
                 WHERE s.id = $1 AND s.activity_id = $2 AND s.course_id = $3 FOR UPDATE OF s`,
                [submissionId, activityId, id],
              );
              const sub = found.rows[0];
              if (!sub) return "missing";
              if (sub.kind !== "assignment") return "kind";
              if (
                (sub.status !== "Submitted" && sub.status !== "Graded") ||
                sub.revision_count !== 0
              )
                return "state";
              await db.query(
                `INSERT INTO lms.submission_versions
                   (submission_id, version_no, submission_content, file_reference, file_name,
                    file_size, file_type, submitted_at, return_comment, returned_at, returned_by)
                 SELECT s.id,
                   1 + coalesce((SELECT max(v.version_no) FROM lms.submission_versions v WHERE v.submission_id = s.id), 0),
                   s.submission_content, s.file_reference, s.file_name, s.file_size, s.file_type,
                   s.submitted_at, $2, now(), $3
                 FROM lms.submissions s WHERE s.id = $1`,
                [submissionId, request.body.comment.trim(), user.id],
              );
              await db.query(
                `UPDATE lms.submissions SET status = 'Returned', returned_at = now(),
                   returned_by = $2, return_comment = $3, revision_due_at = $4
                 WHERE id = $1`,
                [submissionId, user.id, request.body.comment.trim(), due],
              );
              await notifyUsers(db, [sub.student_id], {
                kind: "returned",
                title: "A submission was returned for revision",
                link: "/activities",
                payload: { course_id: id, activity_id: activityId },
              });
              return "saved";
            });
            if (result === "kind")
              return reject(reply, 400, "Only assignments can be returned for revision.");
            if (result === "state") return reject(reply, 409, cannotReturn);
            return result === "saved" ? reply.code(204).send() : inaccessible(reply);
          },
        );
      });

      learning.post<{
        Params: ActivityParams;
        Body: { file_name: string; file_size: number; file_type: string };
      }>(
        "/courses/:id/activities/:activityId/upload-url",
        {
          onRequest: async (request, reply) => {
            if (request.learningUser?.role !== "Student")
              return reject(reply, 403, "Student access is required.");
          },
          schema: { params: activityParams, body: uploadBody },
        },
        async (request, reply) => {
          if (!storageConfigured()) return reject(reply, 503, storageOff);
          const user = request.learningUser!;
          const courseId = request.params.id.toLowerCase();
          const activityId = request.params.activityId.toLowerCase();
          // Counted before any await so parallel requests cannot bypass the limit.
          if (!allowUpload(`${user.id}:${activityId}`))
            return reject(reply, 429, "Too many upload attempts. Try again in a few minutes.");
          const state = await transaction(pool, async (db) => {
            if (!(await availableCourse(db, courseId, user))) return "missing";
            const activity = await db.query<{
              submission_type: SubmissionType;
              kind: string;
              late: boolean;
            }>(
              `SELECT submission_type, kind, (due_date IS NOT NULL AND due_date <= clock_timestamp()) AS late
               FROM lms.activities WHERE id = $1 AND course_id = $2 AND status = 'Active'`,
              [activityId, courseId],
            );
            const row = activity.rows[0];
            if (!row) return "missing";
            if (row.kind === "quiz") return "quiz";
            if (row.submission_type === "text") return "notfile";
            const existing = await db.query<{ open: boolean; expired: boolean }>(
              `SELECT (status = 'Returned' AND revision_count = 0 AND revision_due_at > clock_timestamp()) AS open,
                      (status = 'Returned' AND revision_count = 0 AND revision_due_at <= clock_timestamp()) AS expired
               FROM lms.submissions WHERE activity_id = $1 AND student_id = $2`,
              [activityId, user.id],
            );
            const prior = existing.rows[0];
            if (!prior) return row.late ? "late" : "ok";
            if (prior.open) return "ok";
            return prior.expired ? "revision-late" : "duplicate";
          });
          if (state === "missing") return inaccessible(reply);
          if (state === "quiz") return reject(reply, 400, quizOnly);
          if (state === "notfile")
            return reject(reply, 400, "This activity does not accept file submissions.");
          if (state === "late") return reject(reply, 422, "The activity deadline has passed.");
          if (state === "revision-late")
            return reject(reply, 422, "The revision deadline has passed.");
          if (state === "duplicate")
            return reject(reply, 409, "You already submitted this activity.");
          const studentId = user.id.toLowerCase();
          const path = `${courseId}/${activityId}/${studentId}/${randomUUID()}-${safeFileName(request.body.file_name)}`;
          try {
            // Delete only listed objects no submission or submission version references.
            // Never a blanket prefix wipe: earlier submitted files may live under this prefix.
            try {
              const listed = await listObjects(`${courseId}/${activityId}/${studentId}/`);
              if (listed.length) {
                // Re-check under the submit lock so a concurrent submit cannot lose its file.
                await transaction(pool, async (db) => {
                  await lockSubmission(db, studentId, activityId);
                  const orphans = await db.query<{ path: string }>(
                    `SELECT p.path FROM unnest($1::text[]) AS p (path)
                     WHERE NOT EXISTS (SELECT 1 FROM lms.submissions s WHERE s.file_reference = p.path)
                       AND NOT EXISTS (SELECT 1 FROM lms.submission_versions v WHERE v.file_reference = p.path)`,
                    [listed],
                  );
                  if (orphans.rowCount) await deleteObjects(orphans.rows.map((r) => r.path));
                });
              }
            } catch {
              // best effort
            }
            return { upload_url: await createUploadUrl(path), path };
          } catch (error) {
            if (error instanceof StorageError) return reject(reply, 502, storageDown);
            throw error;
          }
        },
      );

      learning.get<{ Params: ActivityParams & { submissionId: string } }>(
        "/courses/:id/activities/:activityId/submissions/:submissionId/file",
        {
          onRequest: async (request, reply) => {
            const role = request.learningUser?.role;
            if (role !== "Student" && role !== "Instructor")
              return reject(reply, 403, "A student or instructor account is required.");
          },
          schema: { params: gradeParams },
        },
        async (request, reply) => {
          if (!storageConfigured()) return reject(reply, 503, storageOff);
          const { id, activityId, submissionId } = request.params;
          const user = request.learningUser!;
          const file = await transaction(pool, async (db) => {
            if (!(await availableCourse(db, id, user))) return null;
            const found = await db.query<{ file_reference: string; file_name: string }>(
              `SELECT file_reference, file_name FROM lms.submissions
               WHERE id = $1 AND activity_id = $2 AND course_id = $3
                 AND ($4 = 'Instructor' OR student_id = $5) AND file_reference IS NOT NULL`,
              [submissionId, activityId, id, user.role, user.id],
            );
            return found.rows[0] ?? null;
          });
          if (!file) return inaccessible(reply);
          try {
            return {
              url: await createDownloadUrl(file.file_reference, file.file_name),
              file_name: file.file_name,
            };
          } catch (error) {
            if (error instanceof StorageError) return reject(reply, 502, storageDown);
            throw error;
          }
        },
      );

      learning.get<{ Params: ActivityParams & { submissionId: string; versionNo: string } }>(
        "/courses/:id/activities/:activityId/submissions/:submissionId/versions/:versionNo/file",
        {
          onRequest: async (request, reply) => {
            const role = request.learningUser?.role;
            if (role !== "Student" && role !== "Instructor")
              return reject(reply, 403, "A student or instructor account is required.");
          },
          schema: { params: versionParams },
        },
        async (request, reply) => {
          if (!storageConfigured()) return reject(reply, 503, storageOff);
          const { id, activityId, submissionId, versionNo } = request.params;
          const user = request.learningUser!;
          const file = await transaction(pool, async (db) => {
            if (!(await availableCourse(db, id, user))) return null;
            const found = await db.query<{ file_reference: string; file_name: string }>(
              `SELECT v.file_reference, v.file_name
               FROM lms.submission_versions v JOIN lms.submissions s ON s.id = v.submission_id
               WHERE s.id = $1 AND s.activity_id = $2 AND s.course_id = $3 AND v.version_no = $4
                 AND ($5 = 'Instructor' OR s.student_id = $6) AND v.file_reference IS NOT NULL`,
              [submissionId, activityId, id, Number(versionNo), user.role, user.id],
            );
            return found.rows[0] ?? null;
          });
          if (!file) return inaccessible(reply);
          try {
            return {
              url: await createDownloadUrl(file.file_reference, file.file_name),
              file_name: file.file_name,
            };
          } catch (error) {
            if (error instanceof StorageError) return reject(reply, 502, storageDown);
            throw error;
          }
        },
      );

      learning.post<{ Params: ActivityParams; Body: SubmitInput }>(
        "/courses/:id/activities/:activityId/submit",
        {
          onRequest: async (request, reply) => {
            if (request.learningUser?.role !== "Student")
              return reject(reply, 403, "Student access is required.");
          },
          schema: { params: activityParams, body: submitBody },
        },
        async (request, reply) => {
          const { id, activityId } = request.params;
          const user = request.learningUser!;
          const body = request.body;
          const scope = await pool.query<{ submission_type: SubmissionType }>(
            `SELECT a.submission_type FROM lms.activities a
             WHERE a.id = $2 AND a.course_id = $3 AND a.status = 'Active'
               AND a.course_id IN (SELECT c.id ${studentCourses})`,
            [user.id, activityId, id],
          );
          const type = scope.rows[0]?.submission_type;
          if (!type) return inaccessible(reply);
          const file = body.file;
          const prefix = `${id}/${activityId}/${user.id}/`.toLowerCase();
          const ownPath = !!file && file.path.startsWith(prefix);
          if (!submissionShapeValid(type, body)) {
            if (file && ownPath && storageConfigured()) await discard(file.path);
            return reject(reply, 400, "Submit what this activity requires.");
          }
          let fileName: string | null = null;
          if (file) {
            if (!ownPath) return reject(reply, 400, "The uploaded file path is not valid.");
            if (!storageConfigured()) return reject(reply, 503, storageOff);
            let info;
            let head: Uint8Array | null = null;
            try {
              info = await getObjectInfo(file.path);
              if (info) head = await readObjectHead(file.path);
            } catch (error) {
              if (error instanceof StorageError) return reject(reply, 502, storageDown);
              throw error;
            }
            if (
              !info ||
              info.size !== file.size ||
              info.size > MAX_FILE_BYTES ||
              info.contentType !== file.type ||
              !(ALLOWED_FILE_TYPES as readonly string[]).includes(info.contentType) ||
              !head ||
              !matchesSignature(file.type, head)
            ) {
              await discard(file.path);
              return reject(reply, 400, unverified);
            }
            fileName = serverFileName(file.path, file.type);
          }
          const result = await transaction(pool, async (db) => {
            await lockSubmission(db, user.id, activityId);
            if (!(await availableCourse(db, id, user))) return "missing";
            const activity = await db.query<{ submission_type: SubmissionType; kind: string }>(
              "SELECT submission_type, kind FROM lms.activities WHERE id = $1 AND course_id = $2 AND status = 'Active' FOR SHARE",
              [activityId, id],
            );
            if (!activity.rowCount) return "missing";
            if (activity.rows[0]!.kind === "quiz") return "quiz";
            if (activity.rows[0]!.submission_type !== type) return "changed";
            const prior = await db.query<{
              id: string;
              status: string;
              revision_count: number;
              file_reference: string | null;
            }>(
              `SELECT id, status, revision_count, file_reference FROM lms.submissions
               WHERE activity_id = $1 AND student_id = $2 FOR UPDATE`,
              [activityId, user.id],
            );
            const old = prior.rows[0];
            if (old) {
              if (old.status !== "Returned" || old.revision_count !== 0)
                return old.file_reference === file?.path ? "duplicate-same" : "duplicate";
              // One resubmission, in place, until the instructor's revision deadline.
              const revised = await db.query(
                `UPDATE lms.submissions SET submission_content = $2, file_reference = $3,
                   file_name = $4, file_size = $5, file_type = $6, status = 'Submitted',
                   submitted_at = clock_timestamp(), revision_count = 1
                 WHERE id = $1 AND status = 'Returned' AND revision_count = 0
                   AND clock_timestamp() < revision_due_at
                 RETURNING id`,
                [
                  old.id,
                  body.response?.trim() ?? null,
                  file?.path ?? null,
                  fileName,
                  file?.size ?? null,
                  file?.type ?? null,
                ],
              );
              return revised.rowCount ? revised.rows[0] : "revision-late";
            }
            const inserted = await db.query(
              `
            INSERT INTO lms.submissions (activity_id, course_id, student_id, submission_content,
              file_reference, file_name, file_size, file_type, submitted_at)
            SELECT a.id, a.course_id, $3, $4, $5, $6, $7, $8, clock_timestamp() FROM lms.activities a
            WHERE a.id = $1 AND a.course_id = $2 AND (a.due_date IS NULL OR a.due_date > clock_timestamp())
            ON CONFLICT (activity_id, student_id) DO NOTHING RETURNING id`,
              [
                activityId,
                id,
                user.id,
                body.response?.trim() ?? null,
                file?.path ?? null,
                fileName,
                file?.size ?? null,
                file?.type ?? null,
              ],
            );
            if (inserted.rowCount) return inserted.rows[0];
            const existing = await db.query<{ file_reference: string | null }>(
              "SELECT file_reference FROM lms.submissions WHERE activity_id = $1 AND student_id = $2",
              [activityId, user.id],
            );
            if (!existing.rowCount) return "late";
            // Never delete an object that an existing submission already references.
            return existing.rows[0]!.file_reference === file?.path ? "duplicate-same" : "duplicate";
          });
          if (result === "quiz") {
            if (file) await discard(file.path);
            return reject(reply, 400, quizOnly);
          }
          if (result === "revision-late") {
            if (file) await discard(file.path);
            return reject(reply, 422, "The revision deadline has passed.");
          }
          if (file && typeof result === "string" && result !== "duplicate-same")
            await discard(file.path);
          if (result === "duplicate-same")
            return reject(reply, 409, "You already submitted this activity.");
          if (result === "missing") return inaccessible(reply);
          if (result === "changed")
            return reject(reply, 400, "Submit what this activity requires.");
          if (result === "late") return reject(reply, 422, "The activity deadline has passed.");
          if (result === "duplicate")
            return reject(reply, 409, "You already submitted this activity.");
          return reply.code(201).send(result);
        },
      );
    },
    { prefix: "/learning" },
  );
}

async function saveActivity(
  pool: Pool,
  user: User,
  courseId: string,
  input: ActivityInput,
  reply: FastifyReply,
  activityId?: string,
) {
  const due = new Date(input.due_date);
  if (!Number.isFinite(due.getTime()) || input.max_points !== Number(input.max_points.toFixed(2))) {
    return reject(
      reply,
      422,
      "Enter a valid deadline and maximum score with up to two decimal places.",
    );
  }
  const material = input.material_url?.trim();
  if (material) {
    const url = URL.parse(material);
    if (url?.protocol !== "https:" || url.username || url.password)
      return reject(reply, 422, "Enter an HTTPS link for learning materials.");
  }
  const fields = [
    input.title.trim(),
    input.description.trim(),
    due,
    input.max_points,
    material || null,
    courseId,
    input.submission_type ?? null,
  ];
  const result = await transaction(pool, async (db) => {
    if (!(await availableCourse(db, courseId, user))) return "missing";
    let prior: PriorActivity | undefined;
    if (activityId) {
      const activity = await db.query<PriorActivity>(
        `SELECT kind, time_limit_minutes, attempts_allowed, category_id, max_points::float8 AS max_points
         FROM lms.activities WHERE id = $1 AND course_id = $2 FOR UPDATE`,
        [activityId, courseId],
      );
      prior = activity.rows[0];
      if (!prior) return "missing";
    }
    const kind = input.kind ?? prior?.kind ?? "assignment";
    if (prior && kind !== prior.kind) {
      const used = await db.query(
        `SELECT 1 FROM lms.submissions WHERE activity_id = $1
         UNION ALL SELECT 1 FROM lms.quiz_attempts WHERE activity_id = $1 LIMIT 1`,
        [activityId],
      );
      if (used.rowCount) return "kind";
    }
    if (prior?.kind === "quiz" && kind === "quiz" && input.max_points !== prior.max_points) {
      const started = await db.query(
        "SELECT 1 FROM lms.quiz_attempts WHERE activity_id = $1 LIMIT 1",
        [activityId],
      );
      if (started.rowCount) return "quizpoints";
    }
    let timeLimit: number | null;
    let attempts: number;
    if (kind === "quiz") {
      const before = prior?.kind === "quiz" ? prior : undefined;
      timeLimit = input.time_limit_minutes ?? null;
      if (input.time_limit_minutes === undefined) timeLimit = before?.time_limit_minutes ?? null;
      attempts = input.attempts_allowed ?? before?.attempts_allowed ?? 1;
    } else {
      if (
        (input.time_limit_minutes !== undefined && input.time_limit_minutes !== null) ||
        (input.attempts_allowed !== undefined && input.attempts_allowed !== 1)
      )
        return "quizsettings";
      timeLimit = null;
      attempts = 1;
    }
    let categoryId: string | null;
    if (input.category_id !== undefined) {
      categoryId = input.category_id;
      if (categoryId) {
        const own = await db.query(
          "SELECT 1 FROM lms.grade_categories WHERE id = $1 AND course_id = $2",
          [categoryId, courseId],
        );
        if (!own.rowCount) return "category";
      }
    } else if (prior && prior.kind === kind) {
      categoryId = prior.category_id;
    } else {
      // New activity, or its kind changed without a category: re-default by kind.
      await ensureCategories(db, courseId);
      const def = await db.query<{ id: string }>(
        `SELECT id FROM lms.grade_categories
         WHERE course_id = $1 AND lower(btrim(name)) = $2`,
        [courseId, kind === "quiz" ? "quizzes" : "activities"],
      );
      categoryId = def.rows[0]?.id ?? null;
    }
    const extra = [kind, timeLimit, attempts, categoryId];
    if (!activityId) {
      const { rows } = await db.query(
        `
        INSERT INTO lms.activities (title, description, due_date, max_points, material_url, course_id, submission_type,
          kind, time_limit_minutes, attempts_allowed, category_id)
        VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, 'text'), $8, $9, $10, $11) RETURNING id`,
        [...fields, ...extra],
      );
      await notifyCourseStudents(db, courseId, {
        kind: "activity",
        title: `New ${kind}: ${input.title.trim()}`.slice(0, 200),
        link: "/activities",
        payload: { course_id: courseId, activity_id: rows[0].id },
      });
      return rows[0];
    }
    const existing = await db.query(
      "SELECT 1 FROM lms.grades WHERE activity_id = $1 AND grade > $2 LIMIT 1",
      [activityId, input.max_points],
    );
    if (existing.rowCount) return "score";
    await db.query(
      `
      UPDATE lms.activities SET title = $1, description = $2, due_date = $3,
        max_points = $4, material_url = $5, submission_type = COALESCE($8, submission_type),
        kind = $9, time_limit_minutes = $10, attempts_allowed = $11, category_id = $12,
        updated_at = now()
      WHERE course_id = $6 AND id = $7`,
      [...fields.slice(0, 6), activityId, fields[6], ...extra],
    );
    return "saved";
  });
  if (result === "missing") return inaccessible(reply);
  if (result === "kind") return reject(reply, 409, kindLocked);
  if (result === "quizsettings")
    return reject(reply, 422, "Time limits and multiple attempts apply to quizzes only.");
  if (result === "quizpoints")
    return reject(reply, 409, "Points cannot change after students have started the quiz.");
  if (result === "category") return reject(reply, 400, "Choose a category from this course.");
  if (result === "score")
    return reject(reply, 422, "The maximum score cannot be lower than a grade already awarded.");
  return result === "saved" ? reply.code(204).send() : reply.code(201).send(result);
}
