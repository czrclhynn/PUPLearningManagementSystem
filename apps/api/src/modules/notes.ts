import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    notesUser: User | null;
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
const noteFields = {
  title: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
  body: { type: "string", maxLength: 50000 },
  course_id: { anyOf: [uuid, { type: "null" }] },
  bookmarked: { type: "boolean" },
};
const idParams = object({ id: uuid }, ["id"]);
const listQuery = object(
  {
    courseId: { anyOf: [uuid, { type: "string", enum: ["none"] }] },
    bookmarked: { type: "string", enum: ["true"] },
    q: { type: "string", maxLength: 100 },
  },
  [],
);
const createBody = object(noteFields, ["title"]);
const patchBody = object(noteFields, [], { minProperties: 1 });

type IdParams = { id: string };
type ListQuery = { courseId?: string; bookmarked?: string; q?: string };
type NoteBody = {
  title?: string;
  body?: string;
  course_id?: string | null;
  bookmarked?: boolean;
};

const invalid = "Check the required fields and try again.";
const unavailable = "This record is unavailable in your workspace.";
const maxNotes = 2000;

const noteColumns = `n.id, n.course_id, c.course_code, n.title, n.body, n.bookmarked,
  n.created_at, n.updated_at`;
const noteFrom = `FROM lms.notes n LEFT JOIN lms.courses c ON c.id = n.course_id`;

// Courses the caller may attach notes to.
async function attachableCourses(db: Pool | PoolClient, user: User) {
  const { rows } = await db.query<{ id: string; code: string; title: string }>(
    `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
     WHERE c.status = 'Active' AND (
       ($2::text = 'Instructor' AND c.instructor_id = $1::uuid)
       OR ($2::text = 'Student' AND EXISTS (
         SELECT 1 FROM lms.enrollments e
         WHERE e.course_id = c.id AND e.student_id = $1::uuid AND e.status = 'Active')))
     ORDER BY c.course_code`,
    [user.id, user.role],
  );
  return rows;
}

async function findNote(db: Pool | PoolClient, id: string, user: User, lock = false) {
  const { rows } = await db.query(
    `SELECT ${noteColumns} ${noteFrom}
     WHERE n.id = $1::uuid AND n.owner_id = $2::uuid${lock ? " FOR UPDATE OF n" : ""}`,
    [id, user.id],
  );
  return rows[0] as Record<string, unknown> | undefined;
}

export function registerNotes(app: FastifyInstance, pool: Pool) {
  app.register(
    async (notes) => {
      notes.decorateRequest("notesUser", null);
      notes.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.notesUser = user;
      });

      notes.get<{ Querystring: ListQuery }>(
        "/",
        { schema: { querystring: listQuery } },
        async (request) => {
          const user = request.notesUser!;
          const { courseId, bookmarked, q } = request.query;
          const term = q?.trim() ? `%${q.trim().replace(/[\\%_]/g, "\\$&")}%` : null;
          const { rows } = await pool.query(
            `SELECT ${noteColumns} ${noteFrom}
             WHERE n.owner_id = $1::uuid
               AND ($2::text IS NULL
                    OR ($2::text = 'none' AND n.course_id IS NULL)
                    OR n.course_id::text = lower($2::text))
               AND ($3::boolean IS NOT TRUE OR n.bookmarked)
               AND ($4::text IS NULL
                    OR n.title ILIKE $4::text ESCAPE '\\' OR n.body ILIKE $4::text ESCAPE '\\')
             ORDER BY n.bookmarked DESC, n.updated_at DESC, n.id LIMIT 500`,
            [user.id, courseId ?? null, bookmarked === "true" ? true : null, term],
          );
          return { notes: rows, courses: await attachableCourses(pool, user) };
        },
      );

      notes.post<{ Body: NoteBody }>(
        "/",
        // Notes allow 50,000 characters, above the global 32 KiB body limit.
        { bodyLimit: 262144, schema: { body: createBody } },
        async (request, reply) => {
          const user = request.notesUser!;
          const body = request.body;
          const title = body.title!.trim();
          if (!title) return reject(reply, 400, invalid);
          const courseId = body.course_id ?? null;
          const created = await transaction(pool, async (db) => {
            const owner = await db.query(
              // FOR UPDATE serialises one user's creates so the note cap cannot be raced.
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR UPDATE",
              [user.id],
            );
            if (!owner.rowCount) return null;
            const total = await db.query<{ count: string }>(
              "SELECT count(*) FROM lms.notes WHERE owner_id = $1::uuid",
              [user.id],
            );
            if (Number(total.rows[0]!.count) >= maxNotes) return "limit" as const;
            if (courseId !== null) {
              const allowed = await attachableCourses(db, user);
              if (!allowed.some((c) => c.id === courseId)) return null;
            }
            const { rows } = await db.query<{ id: string }>(
              `INSERT INTO lms.notes (owner_id, course_id, title, body, bookmarked)
               VALUES ($1, $2, $3, $4, $5) RETURNING id`,
              [user.id, courseId, title, body.body ?? "", body.bookmarked ?? false],
            );
            return findNote(db, rows[0]!.id, user);
          });
          if (created === "limit")
            return reject(reply, 422, "You have reached the limit of 2000 notes.");
          if (!created) return reject(reply, 404, unavailable);
          return reply.code(201).send(created);
        },
      );

      notes.patch<{ Params: IdParams; Body: NoteBody }>(
        "/:id",
        { bodyLimit: 262144, schema: { params: idParams, body: patchBody } },
        async (request, reply) => {
          const user = request.notesUser!;
          const body = request.body;
          const has = (key: keyof NoteBody) => Object.hasOwn(body, key);
          if (has("title") && !body.title!.trim()) return reject(reply, 400, invalid);
          const result = await transaction(pool, async (db) => {
            const owner = await db.query(
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
              [user.id],
            );
            if (!owner.rowCount) return undefined;
            if (!(await findNote(db, request.params.id, user, true))) return undefined;
            if (
              has("course_id") &&
              body.course_id &&
              !(await attachableCourses(db, user)).some((c) => c.id === body.course_id)
            )
              return undefined;
            await db.query(
              `UPDATE lms.notes SET
                 title = CASE WHEN $3::boolean THEN $4::text ELSE title END,
                 body = CASE WHEN $5::boolean THEN $6::text ELSE body END,
                 bookmarked = CASE WHEN $7::boolean THEN $8::boolean ELSE bookmarked END,
                 course_id = CASE WHEN $9::boolean THEN $10::uuid ELSE course_id END,
                 updated_at = now()
               WHERE id = $1::uuid AND owner_id = $2::uuid`,
              [
                request.params.id,
                user.id,
                has("title"),
                body.title?.trim() ?? null,
                has("body"),
                body.body ?? null,
                has("bookmarked"),
                body.bookmarked ?? null,
                has("course_id"),
                body.course_id ?? null,
              ],
            );
            return findNote(db, request.params.id, user);
          });
          if (!result) return reject(reply, 404, unavailable);
          return result;
        },
      );

      notes.delete<{ Params: IdParams }>(
        "/:id",
        { schema: { params: idParams } },
        async (request, reply) => {
          const { rowCount } = await pool.query(
            "DELETE FROM lms.notes WHERE id = $1::uuid AND owner_id = $2::uuid",
            [request.params.id, request.notesUser!.id],
          );
          if (!rowCount) return reject(reply, 404, unavailable);
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/notes" },
  );
}
