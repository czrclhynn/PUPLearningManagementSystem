import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";
import { notifyUsers } from "./notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    discussionsUser: User | null;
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
const text = (max: number) => ({ type: "string", minLength: 1, maxLength: max, pattern: "\\S" });
const status = { type: "string", enum: ["Active", "Inactive"] };
const idParams = object({ id: uuid }, ["id"]);
const replyParams = object({ id: uuid, replyId: uuid }, ["id", "replyId"]);
const listQuery = object(
  { courseId: uuid, includeInactive: { type: "string", enum: ["true", "false"] } },
  [],
);
const createBody = object({ course_id: uuid, title: text(200), body: text(10000) }, [
  "course_id",
  "title",
  "body",
]);
const replyBody = object({ body: text(5000) }, ["body"]);
const patchThreadBody = object(
  {
    title: text(200),
    body: text(10000),
    pinned: { type: "boolean" },
    locked: { type: "boolean" },
    status,
  },
  [],
  { minProperties: 1 },
);
const patchReplyBody = object({ body: text(5000), status }, [], { minProperties: 1 });

type IdParams = { id: string };
type ReplyParams = { id: string; replyId: string };
type ListQuery = { courseId?: string; includeInactive?: string };
type ThreadPatch = {
  title?: string;
  body?: string;
  pinned?: boolean;
  locked?: boolean;
  status?: "Active" | "Inactive";
};
type ReplyPatch = { body?: string; status?: "Active" | "Inactive" };

const invalid = "Check the required fields and try again.";
const unavailable = "This record is unavailable in your workspace.";
const readOnly = "Administrators have read-only access to discussions.";
const forbidden = "You do not have permission to do that.";
const editForbidden = "Only the author can edit this post.";

// $1 = caller id, $2 = caller role. Course alias must be "c".
const access = `c.status = 'Active' AND (
  $2::text = 'Administrator'
  OR ($2::text = 'Instructor' AND c.instructor_id = $1::uuid)
  OR ($2::text = 'Student' AND EXISTS (
    SELECT 1 FROM lms.enrollments e
    WHERE e.course_id = c.id AND e.student_id = $1::uuid AND e.status = 'Active')))`;
const isModerator = `(c.instructor_id = $1::uuid)`;
const canSeeAll = `(c.instructor_id = $1::uuid OR $2::text = 'Administrator')`;

const threadSelect = `SELECT t.id, t.course_id, c.course_code, t.author_id,
    u.name AS author_name, u.role AS author_role, t.title, t.body, t.pinned, t.locked, t.status,
    (SELECT count(*)::int FROM lms.discussion_replies r
      WHERE r.thread_id = t.id AND (r.status = 'Active' OR ${canSeeAll})) AS reply_count,
    t.created_at, t.updated_at, t.last_activity_at,
    (t.author_id = $1::uuid AND t.status = 'Active' AND (NOT t.locked OR ${isModerator})) AS can_edit,
    ${isModerator} AS can_moderate
  FROM lms.discussion_threads t
  JOIN lms.courses c ON c.id = t.course_id
  JOIN lms.users u ON u.id = t.author_id`;

const replySelect = `SELECT r.id, r.author_id, u.name AS author_name, u.role AS author_role,
    r.body, r.status, r.created_at, r.updated_at,
    (r.author_id = $1::uuid AND r.status = 'Active' AND (NOT t.locked OR ${isModerator})) AS can_edit
  FROM lms.discussion_replies r
  JOIN lms.discussion_threads t ON t.id = r.thread_id
  JOIN lms.courses c ON c.id = t.course_id
  JOIN lms.users u ON u.id = r.author_id`;

type Db = Pool | PoolClient;

async function accessibleCourses(db: Db, user: User) {
  const { rows } = await db.query<{ id: string; code: string; title: string }>(
    `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
     WHERE ${access} ORDER BY c.course_code`,
    [user.id, user.role],
  );
  return rows;
}

async function findThread(db: Db, id: string, user: User, anyStatus = false) {
  const { rows } = await db.query(
    `${threadSelect} WHERE t.id = $3::uuid AND ${access}
       AND ($4::boolean OR t.status = 'Active' OR ${canSeeAll})`,
    [user.id, user.role, id, anyStatus],
  );
  return rows[0] as Record<string, unknown> | undefined;
}

async function findReply(db: Db, id: string, user: User) {
  // replySelect only references $1, so pass no unused role parameter (Postgres 42P18 otherwise).
  const { rows } = await db.query(`${replySelect} WHERE r.id = $2::uuid`, [user.id, id]);
  return rows[0] as Record<string, unknown> | undefined;
}

type Lock = {
  thread_id: string;
  thread_author: string;
  status: "Active" | "Inactive";
  locked: boolean;
  moderator: boolean;
};

// Locks a visible thread row (and the reply row when given) so permission checks and writes agree.
async function lockThread(db: PoolClient, id: string, user: User) {
  const { rows } = await db.query<Lock>(
    `SELECT t.id AS thread_id, t.author_id AS thread_author, t.status, t.locked,
       ${isModerator} AS moderator
     FROM lms.discussion_threads t JOIN lms.courses c ON c.id = t.course_id
     WHERE t.id = $3::uuid AND ${access} AND (t.status = 'Active' OR ${canSeeAll})
     FOR UPDATE OF t`,
    [user.id, user.role, id],
  );
  return rows[0];
}

const maxPosts = 20;
const postWindowMs = 10 * 60000;
const maxTracked = 10000;

export function registerDiscussions(app: FastifyInstance, pool: Pool) {
  app.register(
    async (discussions) => {
      const posts = new Map<string, number[]>();
      const sweep = setInterval(() => {
        const cutoff = Date.now() - postWindowMs;
        for (const [key, times] of posts)
          if (!times.some((time) => time > cutoff)) posts.delete(key);
      }, 60000).unref();
      discussions.addHook("onClose", async () => clearInterval(sweep));

      // Counts the post before any await so parallel requests cannot bypass the limit.
      const allowPost = (key: string) => {
        const now = Date.now();
        const recent = (posts.get(key) ?? []).filter((time) => time > now - postWindowMs);
        if (recent.length >= maxPosts) return false;
        // Re-insert so Map order tracks recency; evict the least recently active key at the cap.
        posts.delete(key);
        if (posts.size >= maxTracked) {
          const oldest = posts.keys().next();
          if (!oldest.done) posts.delete(oldest.value);
        }
        posts.set(key, [...recent, now]);
        return true;
      };
      const tooMany = "You are posting too quickly. Try again in a few minutes.";

      discussions.decorateRequest("discussionsUser", null);
      discussions.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.discussionsUser = user;
      });

      discussions.get<{ Querystring: ListQuery }>(
        "/",
        { schema: { querystring: listQuery } },
        async (request) => {
          const user = request.discussionsUser!;
          const { courseId, includeInactive } = request.query;
          return transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const { rows } = await db.query(
              `${threadSelect}
               WHERE ${access}
                 AND ($3::uuid IS NULL OR t.course_id = $3::uuid)
                 AND (t.status = 'Active' OR ($4::boolean AND ${canSeeAll}))
               ORDER BY t.pinned DESC, t.last_activity_at DESC, t.id LIMIT 200`,
              [user.id, user.role, courseId ?? null, includeInactive === "true"],
            );
            return { threads: rows, courses: await accessibleCourses(db, user) };
          });
        },
      );

      discussions.get<{ Params: IdParams }>(
        "/:id",
        { schema: { params: idParams } },
        async (request, reply) => {
          const user = request.discussionsUser!;
          const result = await transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const thread = await findThread(db, request.params.id, user);
            if (!thread) return null;
            const { rows } = await db.query(
              `${replySelect}
               WHERE r.thread_id = $3::uuid AND (r.status = 'Active' OR ${canSeeAll})
               ORDER BY r.created_at, r.id LIMIT 1000`,
              [user.id, user.role, request.params.id],
            );
            return { thread, replies: rows };
          });
          if (!result) return reject(reply, 404, unavailable);
          return result;
        },
      );

      discussions.post<{ Body: { course_id: string; title: string; body: string } }>(
        "/",
        { schema: { body: createBody } },
        async (request, reply) => {
          const user = request.discussionsUser!;
          if (user.role === "Administrator") return reject(reply, 403, readOnly);
          const title = request.body.title.trim();
          const body = request.body.body.trim();
          if (!title || !body) return reject(reply, 400, invalid);
          if (!allowPost(user.id)) return reject(reply, 429, tooMany);
          const created = await transaction(pool, async (db) => {
            const course = await db.query(
              `SELECT 1 FROM lms.courses c WHERE c.id = $3::uuid AND ${access} FOR SHARE OF c`,
              [user.id, user.role, request.body.course_id],
            );
            if (!course.rowCount) return null;
            const { rows } = await db.query<{ id: string }>(
              `INSERT INTO lms.discussion_threads (course_id, author_id, title, body)
               VALUES ($1, $2, $3, $4) RETURNING id`,
              [request.body.course_id, user.id, title, body],
            );
            return findThread(db, rows[0]!.id, user);
          });
          if (!created) return reject(reply, 404, unavailable);
          return reply.code(201).send(created);
        },
      );

      discussions.post<{ Params: IdParams; Body: { body: string } }>(
        "/:id/replies",
        { schema: { params: idParams, body: replyBody } },
        async (request, reply) => {
          const user = request.discussionsUser!;
          if (user.role === "Administrator") return reject(reply, 403, readOnly);
          const body = request.body.body.trim();
          if (!body) return reject(reply, 400, invalid);
          if (!allowPost(user.id)) return reject(reply, 429, tooMany);
          const result = await transaction(pool, async (db) => {
            const thread = await lockThread(db, request.params.id, user);
            if (!thread || thread.status !== "Active") return { status: 404 as const };
            if (thread.locked && !thread.moderator) return { status: 403 as const };
            const { rows } = await db.query<{ id: string }>(
              `INSERT INTO lms.discussion_replies (thread_id, author_id, body)
               VALUES ($1, $2, $3) RETURNING id`,
              [request.params.id, user.id, body],
            );
            await db.query(
              "UPDATE lms.discussion_threads SET last_activity_at = now() WHERE id = $1::uuid",
              [request.params.id],
            );
            if (thread.thread_author !== user.id)
              await notifyUsers(db, [thread.thread_author], {
                kind: "discussion_reply",
                title: "New reply to your discussion",
                link: "/discussions",
                payload: { thread_id: request.params.id.toLowerCase() },
              });
            return { status: 201 as const, row: await findReply(db, rows[0]!.id, user) };
          });
          if (result.status === 404) return reject(reply, 404, unavailable);
          if (result.status === 403) return reject(reply, 403, "This thread is locked.");
          return reply.code(201).send(result.row);
        },
      );

      discussions.patch<{ Params: IdParams; Body: ThreadPatch }>(
        "/:id",
        { schema: { params: idParams, body: patchThreadBody } },
        async (request, reply) => {
          const user = request.discussionsUser!;
          if (user.role === "Administrator") return reject(reply, 403, readOnly);
          const body = request.body;
          const has = (key: keyof ThreadPatch) => Object.hasOwn(body, key);
          const title = body.title?.trim();
          const content = body.body?.trim();
          if ((has("title") && !title) || (has("body") && !content))
            return reject(reply, 400, invalid);
          const result = await transaction(pool, async (db) => {
            const thread = await lockThread(db, request.params.id, user);
            if (!thread) return 404 as const;
            const mod = thread.moderator;
            const author = thread.thread_author === user.id;
            if (!mod && thread.status !== "Active") return 404 as const;
            if ((has("pinned") || has("locked")) && !mod) return 403 as const;
            if (has("title") || has("body")) {
              // Only the author edits title/body; moderators may not rewrite others' posts.
              if (!author || thread.status !== "Active" || (thread.locked && !mod))
                return "edit" as const;
            }
            if (has("status") && !mod && !(author && body.status === "Inactive"))
              return 403 as const;
            await db.query(
              `UPDATE lms.discussion_threads SET
                 title = CASE WHEN $2::boolean THEN $3::text ELSE title END,
                 body = CASE WHEN $4::boolean THEN $5::text ELSE body END,
                 pinned = CASE WHEN $6::boolean THEN $7::boolean ELSE pinned END,
                 locked = CASE WHEN $8::boolean THEN $9::boolean ELSE locked END,
                 status = COALESCE($10::text, status),
                 updated_at = now()
               WHERE id = $1::uuid`,
              [
                request.params.id,
                has("title"),
                title ?? null,
                has("body"),
                content ?? null,
                has("pinned"),
                body.pinned ?? null,
                has("locked"),
                body.locked ?? null,
                body.status ?? null,
              ],
            );
            return findThread(db, request.params.id, user, true);
          });
          if (result === 404) return reject(reply, 404, unavailable);
          if (result === 403) return reject(reply, 403, forbidden);
          if (result === "edit") return reject(reply, 403, editForbidden);
          if (!result) return reject(reply, 404, unavailable);
          return result;
        },
      );

      discussions.patch<{ Params: ReplyParams; Body: ReplyPatch }>(
        "/:id/replies/:replyId",
        { schema: { params: replyParams, body: patchReplyBody } },
        async (request, reply) => {
          const user = request.discussionsUser!;
          if (user.role === "Administrator") return reject(reply, 403, readOnly);
          const body = request.body;
          const has = (key: keyof ReplyPatch) => Object.hasOwn(body, key);
          const content = body.body?.trim();
          if (has("body") && !content) return reject(reply, 400, invalid);
          const result = await transaction(pool, async (db) => {
            const thread = await lockThread(db, request.params.id, user);
            if (!thread) return 404 as const;
            const found = await db.query<{ author_id: string; status: "Active" | "Inactive" }>(
              `SELECT author_id, status FROM lms.discussion_replies
               WHERE id = $2::uuid AND thread_id = $1::uuid FOR UPDATE`,
              [request.params.id, request.params.replyId],
            );
            const existing = found.rows[0];
            if (!existing) return 404 as const;
            const mod = thread.moderator;
            const author = existing.author_id === user.id;
            if (!mod && (thread.status !== "Active" || existing.status !== "Active"))
              return 404 as const;
            if (has("body") && !(author && existing.status === "Active" && (!thread.locked || mod)))
              return "edit" as const;
            if (has("status") && !mod && !(author && body.status === "Inactive"))
              return 403 as const;
            await db.query(
              `UPDATE lms.discussion_replies SET
                 body = CASE WHEN $3::boolean THEN $4::text ELSE body END,
                 status = COALESCE($5::text, status),
                 updated_at = now()
               WHERE id = $2::uuid AND thread_id = $1::uuid`,
              [
                request.params.id,
                request.params.replyId,
                has("body"),
                content ?? null,
                body.status ?? null,
              ],
            );
            return findReply(db, request.params.replyId, user);
          });
          if (result === 404) return reject(reply, 404, unavailable);
          if (result === 403) return reject(reply, 403, forbidden);
          if (result === "edit") return reject(reply, 403, editForbidden);
          if (!result) return reject(reply, 404, unavailable);
          return result;
        },
      );
    },
    { prefix: "/discussions" },
  );
}
