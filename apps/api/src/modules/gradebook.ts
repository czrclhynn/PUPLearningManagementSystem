import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import {
  computeCourseGrades,
  ensureCategories,
  recordGrade,
  type StudentGrade,
} from "../grading.js";
import { currentUser, reject, type User } from "./auth.js";
import { notifyUsers } from "./notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    gradebookUser: User | null;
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
const categoriesBody = object(
  {
    categories: {
      type: "array",
      minItems: 1,
      maxItems: 10,
      items: object(
        {
          id: uuid,
          name: { type: "string", minLength: 1, maxLength: 60, pattern: "\\S" },
          weight_percent: { type: "number", minimum: 0, maximum: 100 },
        },
        ["name", "weight_percent"],
      ),
    },
  },
  ["categories"],
);
const gradeBody = object(
  {
    student_id: uuid,
    activity_id: uuid,
    score: { anyOf: [{ type: "number", minimum: 0, maximum: 99999.99 }, { type: "null" }] },
    feedback: { anyOf: [{ type: "string", maxLength: 5000 }, { type: "null" }] },
  },
  ["student_id", "activity_id", "score"],
);
const historyQuery = object({ student_id: uuid, activity_id: uuid }, []);

type CourseParams = { id: string };
type Category = { id: string; name: string; weight_percent: string; position: number };

const unavailable = "This record is unavailable in your workspace.";
const movePrompt = "Move this category's activities before removing it.";
const noCategory = "Choose a category from this course.";
const scoreMessage =
  "Enter a score from zero to the activity maximum, with up to two decimal places.";

const inaccessible = (reply: Parameters<typeof reject>[0]) => reject(reply, 404, unavailable);

// Course the caller may read: owning instructor, or an administrator (read-only).
async function readableCourse(db: Pool | PoolClient, id: string, user: User) {
  const { rows } = await db.query<{ id: string; code: string; title: string }>(
    `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
     WHERE c.id = $1 AND ($2 = 'Administrator' OR c.instructor_id = $3)`,
    [id, user.role, user.id],
  );
  return rows[0];
}

// Locks the caller (still Active) and their own Active course for a write.
async function writableCourse(db: PoolClient, id: string, user: User, exclusive = false) {
  const locked = await db.query(
    "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
    [user.id],
  );
  if (!locked.rowCount) return false;
  const sql = exclusive
    ? "SELECT 1 FROM lms.courses WHERE id = $1 AND status = 'Active' AND instructor_id = $2 FOR UPDATE"
    : "SELECT 1 FROM lms.courses WHERE id = $1 AND status = 'Active' AND instructor_id = $2 FOR SHARE";
  const course = await db.query(sql, [id, user.id]);
  return !!course.rowCount;
}

type Cell = { score: string | null; submission_status: string | null; graded_at: string | null };

async function loadGradebook(db: PoolClient, courseId: string) {
  const categories = await db.query<Category & { activity_count: number }>(
    `SELECT gc.id, gc.name, gc.weight_percent::text AS weight_percent, gc.position,
            (SELECT count(*)::int FROM lms.activities a
             WHERE a.category_id = gc.id AND a.status = 'Active') AS activity_count
     FROM lms.grade_categories gc WHERE gc.course_id = $1 ORDER BY gc.position, gc.id`,
    [courseId],
  );
  const activities = await db.query<{ id: string }>(
    `SELECT id, title, kind, max_points::float8 AS max_points, category_id, status, due_date
     FROM lms.activities WHERE course_id = $1 AND status = 'Active'
     ORDER BY due_date NULLS LAST, created_at, id`,
    [courseId],
  );
  const roster = await db.query<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM lms.enrollments e JOIN lms.users u ON u.id = e.student_id
     WHERE e.course_id = $1 AND e.status = 'Active' ORDER BY lower(u.name), u.id`,
    [courseId],
  );
  const cells = await db.query<{
    student_id: string;
    activity_id: string;
    score: string | null;
    submission_status: string | null;
    graded_at: string | null;
  }>(
    `SELECT coalesce(g.student_id, s.student_id) AS student_id,
            coalesce(g.activity_id, s.activity_id) AS activity_id,
            g.grade::text AS score, s.status AS submission_status, g.graded_at
     FROM lms.grades g
     FULL JOIN lms.submissions s ON s.activity_id = g.activity_id AND s.student_id = g.student_id
     WHERE coalesce(g.course_id, s.course_id) = $1`,
    [courseId],
  );
  const computed = await computeCourseGrades(db, courseId);
  const activityIds = new Set(activities.rows.map((a) => a.id));
  const byStudent = new Map<string, Record<string, Cell>>();
  for (const cell of cells.rows) {
    if (!activityIds.has(cell.activity_id)) continue;
    const row = byStudent.get(cell.student_id) ?? {};
    row[cell.activity_id] = {
      score: cell.score,
      submission_status: cell.submission_status,
      graded_at: cell.graded_at,
    };
    byStudent.set(cell.student_id, row);
  }
  const gradeFor = new Map<string, StudentGrade>(computed.students.map((s) => [s.student_id, s]));
  const students = roster.rows.map((student) => ({
    id: student.id,
    name: student.name,
    grades: byStudent.get(student.id) ?? {},
    ...gradeFor.get(student.id)!,
  }));
  return {
    categories: categories.rows,
    activities: activities.rows,
    students,
    warnings: computed.warnings,
  };
}

function csvCell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function registerGradebook(app: FastifyInstance, pool: Pool) {
  app.register(
    async (gradebook) => {
      gradebook.decorateRequest("gradebookUser", null);
      gradebook.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.gradebookUser = user;
      });
      const staffOnly = async (
        request: { gradebookUser: User | null },
        reply: Parameters<typeof reject>[0],
      ) => {
        const role = request.gradebookUser?.role;
        if (role !== "Instructor" && role !== "Administrator")
          return reject(reply, 403, "Staff access is required.");
      };
      const instructorOnly = async (
        request: { gradebookUser: User | null },
        reply: Parameters<typeof reject>[0],
      ) => {
        if (request.gradebookUser?.role !== "Instructor")
          return reject(reply, 403, "Instructor access is required.");
      };

      // Creates the default categories (idempotent) before a consistent read.
      const prepare = async (id: string, user: User) => {
        const found = await readableCourse(pool, id, user);
        if (!found) return null;
        // Only the owning instructor writes; administrator reads never create rows.
        if (user.role === "Instructor") await transaction(pool, (db) => ensureCategories(db, id));
        return found;
      };

      gradebook.get<{ Params: CourseParams }>(
        "/courses/:id",
        { onRequest: staffOnly, schema: { params: courseParams } },
        async (request, reply) => {
          const user = request.gradebookUser!;
          const course = await prepare(request.params.id, user);
          if (!course) return inaccessible(reply);
          const data = await transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            return loadGradebook(db, course.id);
          });
          return { course, ...data };
        },
      );

      gradebook.put<{
        Params: CourseParams;
        Body: { categories: { id?: string; name: string; weight_percent: number }[] };
      }>(
        "/courses/:id/categories",
        { onRequest: instructorOnly, schema: { params: courseParams, body: categoriesBody } },
        async (request, reply) => {
          const user = request.gradebookUser!;
          const incoming = request.body.categories.map((c) => ({
            id: c.id?.toLowerCase(),
            name: c.name.trim(),
            weight: c.weight_percent,
          }));
          if (incoming.some((c) => c.weight !== Number(c.weight.toFixed(2))))
            return reject(reply, 422, "Weights can have up to two decimal places.");
          if (incoming.reduce((sum, c) => sum + Math.round(c.weight * 100), 0) !== 10000)
            return reject(reply, 422, "Category weights must add up to 100%.");
          const names = incoming.map((c) => c.name.toLowerCase());
          if (new Set(names).size !== names.length)
            return reject(reply, 422, "Category names must be different from each other.");
          const ids = incoming.filter((c) => c.id).map((c) => c.id!);
          if (new Set(ids).size !== ids.length)
            return reject(reply, 422, "Each category can only be listed once.");
          try {
            const result = await transaction(pool, async (db) => {
              if (!(await writableCourse(db, request.params.id, user, true))) return "missing";
              const courseId = request.params.id;
              const current = await db.query<{ id: string }>(
                "SELECT id FROM lms.grade_categories WHERE course_id = $1 FOR UPDATE",
                [courseId],
              );
              const known = new Set(current.rows.map((r) => r.id));
              if (ids.some((id) => !known.has(id))) return "unknown";
              const removed = current.rows.map((r) => r.id).filter((id) => !ids.includes(id));
              if (removed.length) {
                const used = await db.query(
                  "SELECT 1 FROM lms.activities WHERE category_id = ANY($1::uuid[]) LIMIT 1",
                  [removed],
                );
                if (used.rowCount) return "used";
                await db.query("DELETE FROM lms.grade_categories WHERE id = ANY($1::uuid[])", [
                  removed,
                ]);
              }
              // Park names first so swapping two names cannot trip the unique index.
              if (ids.length)
                await db.query(
                  "UPDATE lms.grade_categories SET name = '~' || id::text WHERE id = ANY($1::uuid[])",
                  [ids],
                );
              for (const [position, c] of incoming.entries()) {
                if (c.id)
                  await db.query(
                    `UPDATE lms.grade_categories SET name = $2, weight_percent = $3,
                       position = $4, updated_at = now() WHERE id = $1 AND course_id = $5`,
                    [c.id, c.name, c.weight, position, courseId],
                  );
                else
                  await db.query(
                    `INSERT INTO lms.grade_categories (course_id, name, weight_percent, position)
                     VALUES ($1, $2, $3, $4)`,
                    [courseId, c.name, c.weight, position],
                  );
              }
              const { rows } = await db.query<Category>(
                `SELECT id, name, weight_percent::text AS weight_percent, position
                 FROM lms.grade_categories WHERE course_id = $1 ORDER BY position, id`,
                [courseId],
              );
              return rows;
            });
            if (result === "missing") return inaccessible(reply);
            if (result === "unknown") return reject(reply, 422, noCategory);
            if (result === "used") return reject(reply, 409, movePrompt);
            return { categories: result };
          } catch (error) {
            const code = (error as { code?: string }).code;
            if (code === "23505")
              return reject(reply, 422, "Category names must be different from each other.");
            if (code === "23503") return reject(reply, 409, movePrompt);
            throw error;
          }
        },
      );

      gradebook.patch<{
        Params: CourseParams & { activityId: string };
        Body: { category_id: string | null };
      }>(
        "/courses/:id/activities/:activityId",
        {
          onRequest: instructorOnly,
          schema: {
            params: activityParams,
            body: object({ category_id: { anyOf: [uuid, { type: "null" }] } }, ["category_id"]),
          },
        },
        async (request, reply) => {
          const user = request.gradebookUser!;
          const { id, activityId } = request.params;
          const categoryId = request.body.category_id;
          const result = await transaction(pool, async (db) => {
            if (!(await writableCourse(db, id, user))) return "missing";
            if (categoryId) {
              const own = await db.query(
                "SELECT 1 FROM lms.grade_categories WHERE id = $1 AND course_id = $2 FOR SHARE",
                [categoryId, id],
              );
              if (!own.rowCount) return "category";
            }
            const updated = await db.query(
              `UPDATE lms.activities SET category_id = $1, updated_at = now()
               WHERE id = $2 AND course_id = $3`,
              [categoryId, activityId, id],
            );
            return updated.rowCount ? "saved" : "missing";
          });
          if (result === "category") return reject(reply, 400, noCategory);
          return result === "saved" ? reply.code(204).send() : inaccessible(reply);
        },
      );

      gradebook.put<{
        Params: CourseParams;
        Body: {
          student_id: string;
          activity_id: string;
          score: number | null;
          feedback?: string | null;
        };
      }>(
        "/courses/:id/grades",
        { onRequest: instructorOnly, schema: { params: courseParams, body: gradeBody } },
        async (request, reply) => {
          const user = request.gradebookUser!;
          const { id } = request.params;
          const { student_id, activity_id, score, feedback } = request.body;
          const result = await transaction(pool, async (db) => {
            if (!(await writableCourse(db, id, user))) return "missing";
            const activity = await db.query<{ max_points: number; title: string; kind: string }>(
              `SELECT max_points::float8 AS max_points, title, kind FROM lms.activities
               WHERE id = $1 AND course_id = $2 AND status = 'Active' FOR UPDATE`,
              [activity_id, id],
            );
            if (!activity.rows[0]) return "missing";
            const enrolled = await db.query(
              `SELECT 1 FROM lms.enrollments
               WHERE student_id = $1 AND course_id = $2 AND status = 'Active' FOR SHARE`,
              [student_id, id],
            );
            if (!enrolled.rowCount) return "missing";
            if (activity.rows[0].kind === "quiz") return "quiz";
            const sub = await db.query<{ status: string }>(
              `SELECT CASE WHEN status = 'Returned' AND revision_due_at <= clock_timestamp()
                           THEN 'Expired' ELSE status END AS status
               FROM lms.submissions WHERE activity_id = $1 AND student_id = $2`,
              [activity_id, student_id],
            );
            if (sub.rows[0]?.status === "Returned") return "returned";
            if (
              score !== null &&
              (score > activity.rows[0].max_points || score !== Number(score.toFixed(2)))
            )
              return "score";
            const changed = await recordGrade(db, {
              courseId: id,
              activityId: activity_id,
              studentId: student_id,
              instructorId: user.id,
              grade: score,
              feedback,
              changedBy: user.id,
            });
            if (changed && score !== null)
              await notifyUsers(db, [student_id], {
                kind: "grade",
                title: "Your work has been graded",
                body: activity.rows[0].title,
                link: "/grades",
                payload: { course_id: id, activity_id },
              });
            if (score !== null)
              await db.query(
                "UPDATE lms.submissions SET status = 'Graded' WHERE activity_id = $1 AND student_id = $2",
                [activity_id, student_id],
              );
            else
              await db.query(
                `UPDATE lms.submissions SET status = 'Submitted'
                 WHERE activity_id = $1 AND student_id = $2 AND status = 'Graded'`,
                [activity_id, student_id],
              );
            const computed = await computeCourseGrades(db, id, [student_id]);
            return computed.students[0]!;
          });
          if (result === "score") return reject(reply, 422, scoreMessage);
          if (result === "quiz")
            return reject(reply, 422, "Quiz scores come from attempts. Use quiz review instead.");
          if (result === "returned")
            return reject(reply, 409, "This submission is waiting for the student's revision.");
          if (result === "missing") return inaccessible(reply);
          return { ok: true, student: result };
        },
      );

      gradebook.get<{
        Params: CourseParams;
        Querystring: { student_id?: string; activity_id?: string };
      }>(
        "/courses/:id/history",
        { onRequest: staffOnly, schema: { params: courseParams, querystring: historyQuery } },
        async (request, reply) => {
          const user = request.gradebookUser!;
          const course = await readableCourse(pool, request.params.id, user);
          if (!course) return inaccessible(reply);
          const { rows } = await pool.query(
            `SELECT h.id, h.activity_id, a.title AS activity_title, h.student_id,
                    student.name AS student_name, h.old_grade::text AS old_grade,
                    h.new_grade::text AS new_grade, h.old_feedback, h.new_feedback,
                    h.changed_by, changer.name AS changed_by_name, h.changed_at
             FROM lms.grade_history h
             JOIN lms.activities a ON a.id = h.activity_id
             JOIN lms.users student ON student.id = h.student_id
             JOIN lms.users changer ON changer.id = h.changed_by
             WHERE h.course_id = $1
               AND ($2::uuid IS NULL OR h.student_id = $2::uuid)
               AND ($3::uuid IS NULL OR h.activity_id = $3::uuid)
             ORDER BY h.changed_at DESC, h.id DESC LIMIT 200`,
            [course.id, request.query.student_id ?? null, request.query.activity_id ?? null],
          );
          return { history: rows };
        },
      );

      gradebook.get<{ Params: CourseParams }>(
        "/courses/:id/export.csv",
        { onRequest: staffOnly, schema: { params: courseParams } },
        async (request, reply) => {
          const user = request.gradebookUser!;
          const course = await prepare(request.params.id, user);
          if (!course) return inaccessible(reply);
          const data = await transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            return loadGradebook(db, course.id);
          });
          const header = [
            "Student",
            ...data.activities.map((a) => (a as unknown as { title: string }).title),
            ...data.categories.map((c) => `${c.name} %`),
            "Course %",
            "PUP Grade",
          ];
          const lines = [header.map(csvCell).join(",")];
          for (const student of data.students) {
            const percents = new Map(student.categories.map((c) => [c.category_id, c.percent]));
            lines.push(
              [
                student.name,
                ...data.activities.map((a) => student.grades[a.id]?.score ?? ""),
                ...data.categories.map((c) => percents.get(c.id) ?? ""),
                student.course_percent ?? "",
                student.grade_point ?? "No grade yet",
              ]
                .map(csvCell)
                .join(","),
            );
          }
          const fileName = `${course.code.replace(/[^A-Za-z0-9._-]/g, "_") || "course"}-grades.csv`;
          return reply
            .header("content-type", "text/csv; charset=utf-8")
            .header("content-disposition", `attachment; filename="${fileName}"`)
            .send("﻿" + lines.join("\r\n") + "\r\n");
        },
      );

      gradebook.get<{ Querystring: { termId?: string } }>(
        "/mine",
        {
          onRequest: async (request, reply) => {
            if (request.gradebookUser?.role !== "Student")
              return reject(reply, 403, "Student access is required.");
          },
          schema: {
            querystring: object(
              {
                termId: {
                  type: "string",
                  pattern: "^(all|[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$",
                },
              },
              [],
            ),
          },
        },
        async (request) => {
          const user = request.gradebookUser!;
          const termId =
            request.query.termId && request.query.termId !== "all" ? request.query.termId : null;
          return transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const courses = await db.query<{
              id: string;
              code: string;
              name: string;
              term_id: string | null;
              term_name: string | null;
            }>(
              `SELECT c.id, c.course_code AS code, c.course_name AS name, c.term_id,
                      (SELECT t.name FROM lms.terms t WHERE t.id = c.term_id) AS term_name
               FROM lms.enrollments e JOIN lms.courses c ON c.id = e.course_id
               WHERE e.student_id = $1 AND e.status = 'Active' AND c.status = 'Active'
                 AND ($2::uuid IS NULL OR c.term_id = $2::uuid)
               ORDER BY c.course_code, c.id`,
              [user.id, termId],
            );
            const result = [];
            for (const course of courses.rows) {
              const computed = await computeCourseGrades(db, course.id, [user.id]);
              const items = await db.query(
                `SELECT a.id AS activity_id, a.title, gc.name AS category, a.max_points::float8 AS max_points,
                        CASE WHEN (s.status = 'Returned'
                                   AND (s.revision_due_at IS NULL OR s.revision_due_at > clock_timestamp()))
                               OR (s.revision_count = 1 AND s.status = 'Submitted'
                                   AND g.updated_at < s.submitted_at)
                             THEN NULL ELSE g.grade::text END AS score,
                        CASE WHEN (s.status = 'Returned'
                                   AND (s.revision_due_at IS NULL OR s.revision_due_at > clock_timestamp()))
                               OR (s.revision_count = 1 AND s.status = 'Submitted'
                                   AND g.updated_at < s.submitted_at)
                             THEN NULL ELSE g.feedback END AS feedback,
                        s.status AS submission_status
                 FROM lms.activities a
                 LEFT JOIN lms.grade_categories gc ON gc.id = a.category_id
                 LEFT JOIN lms.grades g ON g.activity_id = a.id AND g.student_id = $2
                 LEFT JOIN lms.submissions s ON s.activity_id = a.id AND s.student_id = $2
                 WHERE a.course_id = $1 AND a.status = 'Active'
                 ORDER BY a.due_date NULLS LAST, a.created_at, a.id`,
                [course.id, user.id],
              );
              result.push({
                course_id: course.id,
                course_code: course.code,
                course_name: course.name,
                term_id: course.term_id,
                term_name: course.term_name,
                ...computed.students[0]!,
                items: items.rows,
              });
            }
            return result;
          });
        },
      );
    },
    { prefix: "/gradebook" },
  );
}
