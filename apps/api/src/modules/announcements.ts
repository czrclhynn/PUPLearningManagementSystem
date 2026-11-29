import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";
import { notifyUsers } from "./notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    announcementUser: User | null;
  }
}

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const object = (properties: object, required: string[], extra: object = {}) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
  ...extra,
});
const titleSchema = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" };
const bodySchema = { type: "string", minLength: 1, maxLength: 10000, pattern: "\\S" };
const idParams = object({ id: uuid }, ["id"]);
const listQuery = object(
  {
    courseId: {
      type: "string",
      pattern: "^(global|[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$",
    },
    includeInactive: { type: "string", enum: ["true", "false"] },
  },
  [],
);
const createBody = object(
  {
    course_id: { anyOf: [uuid, { type: "null" }] },
    title: titleSchema,
    body: bodySchema,
    pinned: { type: "boolean" },
  },
  ["course_id", "title", "body"],
);
const patchBody = object(
  {
    title: titleSchema,
    body: bodySchema,
    pinned: { type: "boolean" },
    status: { type: "string", enum: ["Active", "Inactive"] },
  },
  [],
  { minProperties: 1 },
);

type IdParams = { id: string };
type ListQuery = { courseId?: string; includeInactive?: "true" | "false" };
type CreateBody = { course_id: string | null; title: string; body: string; pinned?: boolean };
type PatchBody = {
  title?: string;
  body?: string;
  pinned?: boolean;
  status?: "Active" | "Inactive";
};

// Query parameters shared by every visibility query:
// $1 caller id, $2 caller role, $3 whether staff asked for inactive announcements.
const from = `FROM lms.announcements a
  JOIN lms.users au ON au.id = a.author_id
  LEFT JOIN lms.courses c ON c.id = a.course_id
  LEFT JOIN lms.announcement_reads r ON r.announcement_id = a.id AND r.user_id = $1::uuid`;
const visible = `(
  (a.course_id IS NULL
    OR $2::text = 'Administrator'
    OR ($2::text = 'Instructor' AND c.instructor_id = $1::uuid)
    OR ($2::text = 'Student' AND c.status = 'Active' AND EXISTS (
      SELECT 1 FROM lms.enrollments e
      WHERE e.course_id = a.course_id AND e.student_id = $1::uuid AND e.status = 'Active')))
  AND (a.status = 'Active'
    OR ($3::boolean AND $2::text <> 'Student' AND ($2::text = 'Administrator' OR a.author_id = $1::uuid)))
)`;
const columns = `a.id, a.course_id, c.course_code, c.course_name AS course_title,
  a.author_id, au.name AS author_name, a.title, a.body, a.pinned, a.status,
  a.created_at, a.updated_at, (r.announcement_id IS NOT NULL) AS read,
  ($2::text = 'Administrator'
    OR ($2::text = 'Instructor' AND a.author_id = $1::uuid
        AND c.instructor_id = $1::uuid AND c.status = 'Active')) AS can_edit`;
const unreadWhere = `${visible} AND a.status = 'Active' AND r.announcement_id IS NULL`;

async function findOne(db: PoolClient, id: string, user: User, lock = false) {
  const { rows } = await db.query(
    `SELECT ${columns} ${from} WHERE a.id = $4::uuid AND ${visible}${lock ? " FOR UPDATE OF a" : ""}`,
    [user.id, user.role, user.role !== "Student", id],
  );
  return rows[0] as (Record<string, unknown> & { can_edit: boolean }) | undefined;
}

async function unreadCount(db: Pool | PoolClient, user: User) {
  const { rows } = await db.query<{ unread: number }>(
    `SELECT count(*)::int AS unread ${from} WHERE ${unreadWhere}`,
    [user.id, user.role, false],
  );
  return rows[0]?.unread ?? 0;
}

export function registerAnnouncements(app: FastifyInstance, pool: Pool) {
  app.register(
    async (announcements) => {
      announcements.decorateRequest("announcementUser", null);
      announcements.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.announcementUser = user;
      });

      announcements.get<{ Querystring: ListQuery }>(
        "/",
        { schema: { querystring: listQuery } },
        async (request) => {
          const user = request.announcementUser!;
          const { courseId, includeInactive } = request.query;
          return transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const params: unknown[] = [user.id, user.role, includeInactive === "true"];
            let filter = "";
            if (courseId === "global") filter = " AND a.course_id IS NULL";
            else if (courseId) {
              params.push(courseId);
              filter = " AND a.course_id = $4::uuid";
            }
            const list = await db.query(
              `SELECT ${columns} ${from} WHERE ${visible}${filter}
               ORDER BY a.pinned DESC, a.created_at DESC, a.id LIMIT 200`,
              params,
            );
            const courses = await db.query(
              `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
               WHERE c.status = 'Active' AND (
                 $2::text = 'Administrator'
                 OR ($2::text = 'Instructor' AND c.instructor_id = $1::uuid)
                 OR ($2::text = 'Student' AND EXISTS (
                   SELECT 1 FROM lms.enrollments e
                   WHERE e.course_id = c.id AND e.student_id = $1::uuid AND e.status = 'Active')))
               ORDER BY c.course_code`,
              [user.id, user.role],
            );
            return {
              announcements: list.rows,
              unread: await unreadCount(db, user),
              courses: courses.rows,
              canPostGlobal: user.role === "Administrator",
            };
          });
        },
      );

      announcements.get("/unread-count", async (request) => ({
        unread: await unreadCount(pool, request.announcementUser!),
      }));

      announcements.post<{ Body: CreateBody }>(
        "/",
        { schema: { body: createBody } },
        async (request, reply) => {
          const user = request.announcementUser!;
          if (user.role === "Student")
            return reject(reply, 403, "Staff access is required to post announcements.");
          const { course_id: courseId, pinned = false } = request.body;
          const title = request.body.title.trim();
          const body = request.body.body.trim();
          if (!title || !body)
            return reject(reply, 400, "Check the required fields and try again.");
          if (courseId === null && user.role !== "Administrator")
            return reject(reply, 403, "Only administrators can post to all courses.");
          const created = await transaction(pool, async (db) => {
            const author = await db.query(
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
              [user.id],
            );
            if (!author.rowCount) return null;
            if (courseId !== null) {
              const course = await db.query(
                `SELECT 1 FROM lms.courses WHERE id = $1 AND status = 'Active'
                 AND ($2 = 'Administrator' OR instructor_id = $3) FOR SHARE`,
                [courseId, user.role, user.id],
              );
              if (!course.rowCount) return null;
            }
            const { rows } = await db.query<{ id: string }>(
              `INSERT INTO lms.announcements (course_id, author_id, title, body, pinned)
               VALUES ($1, $2, $3, $4, $5) RETURNING id`,
              [courseId, user.id, title, body, pinned],
            );
            await db.query(
              `INSERT INTO lms.announcement_reads (announcement_id, user_id) VALUES ($1, $2)
               ON CONFLICT DO NOTHING`,
              [rows[0]!.id, user.id],
            );
            const recipients = await db.query<{ id: string }>(
              courseId === null
                ? "SELECT id FROM lms.users WHERE role = 'Student' AND status = 'Active' AND id <> $1::uuid"
                : `SELECT u.id FROM lms.enrollments e JOIN lms.users u ON u.id = e.student_id
                   WHERE e.course_id = $2::uuid AND e.status = 'Active' AND u.status = 'Active'
                     AND u.id <> $1::uuid`,
              courseId === null ? [user.id] : [user.id, courseId],
            );
            await notifyUsers(
              db,
              recipients.rows.map((row) => row.id),
              {
                kind: "announcement",
                title: `New announcement: ${title}`.slice(0, 200),
                link: "/announcements",
                payload: { announcement_id: rows[0]!.id },
              },
            );
            return findOne(db, rows[0]!.id, user);
          });
          if (!created) return reject(reply, 404, "This record is unavailable in your workspace.");
          return reply.code(201).send(created);
        },
      );

      announcements.patch<{ Params: IdParams; Body: PatchBody }>(
        "/:id",
        { schema: { params: idParams, body: patchBody } },
        async (request, reply) => {
          const user = request.announcementUser!;
          const { pinned, status } = request.body;
          const title = request.body.title?.trim();
          const body = request.body.body?.trim();
          if (title === "" || body === "")
            return reject(reply, 400, "Check the required fields and try again.");
          const result = await transaction(pool, async (db) => {
            const locked = await db.query(
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
              [user.id],
            );
            if (!locked.rowCount) return { status: 404 as const };
            const existing = await findOne(db, request.params.id, user, true);
            if (!existing) return { status: 404 as const };
            if (!existing.can_edit) return { status: 403 as const };
            await db.query(
              `UPDATE lms.announcements SET
                 title = COALESCE($2::text, title),
                 body = COALESCE($3::text, body),
                 pinned = COALESCE($4::boolean, pinned),
                 status = COALESCE($5::text, status),
                 updated_at = now()
               WHERE id = $1`,
              [request.params.id, title ?? null, body ?? null, pinned ?? null, status ?? null],
            );
            return { status: 200 as const, row: await findOne(db, request.params.id, user) };
          });
          if (result.status === 403)
            return reject(reply, 403, "You cannot edit this announcement.");
          if (result.status === 404 || !result.row)
            return reject(reply, 404, "This record is unavailable in your workspace.");
          return result.row;
        },
      );

      announcements.post("/read-all", async (request, reply) => {
        const user = request.announcementUser!;
        await pool.query(
          `INSERT INTO lms.announcement_reads (announcement_id, user_id)
           SELECT a.id, $1::uuid ${from} WHERE ${unreadWhere}
           ON CONFLICT DO NOTHING`,
          [user.id, user.role, false],
        );
        await pool.query(
          `UPDATE lms.notifications SET read_at = now()
           WHERE user_id = $1::uuid AND kind = 'announcement' AND read_at IS NULL`,
          [user.id],
        );
        return reply.code(204).send();
      });

      announcements.post<{ Params: IdParams }>(
        "/:id/read",
        { schema: { params: idParams } },
        async (request, reply) => {
          const user = request.announcementUser!;
          const { rowCount } = await pool.query(
            `INSERT INTO lms.announcement_reads (announcement_id, user_id)
             SELECT a.id, $1::uuid ${from} WHERE a.id = $4::uuid AND ${visible}
             ON CONFLICT DO NOTHING`,
            [user.id, user.role, false, request.params.id],
          );
          if (!rowCount) {
            const seen = await pool.query(`SELECT 1 ${from} WHERE a.id = $4::uuid AND ${visible}`, [
              user.id,
              user.role,
              false,
              request.params.id,
            ]);
            if (!seen.rowCount)
              return reject(reply, 404, "This record is unavailable in your workspace.");
          }
          await pool.query(
            `UPDATE lms.notifications SET read_at = now()
             WHERE user_id = $1::uuid AND kind = 'announcement' AND read_at IS NULL
               AND payload->>'announcement_id' = $2::text`,
            [user.id, request.params.id.toLowerCase()],
          );
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/announcements" },
  );
}
