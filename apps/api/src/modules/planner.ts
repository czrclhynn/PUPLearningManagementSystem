import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    plannerUser: User | null;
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
const taskFields = {
  title: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
  due_date: { anyOf: [{ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, { type: "null" }] },
  course_id: { anyOf: [uuid, { type: "null" }] },
};
const idParams = object({ id: uuid }, ["id"]);
const createBody = object(taskFields, ["title"]);
const patchBody = object({ ...taskFields, done: { type: "boolean" } }, [], { minProperties: 1 });
const orderBody = object(
  { ids: { type: "array", items: uuid, minItems: 1, maxItems: 1000, uniqueItems: true } },
  ["ids"],
);

type IdParams = { id: string };
type TaskBody = {
  title?: string;
  due_date?: string | null;
  course_id?: string | null;
  done?: boolean;
};

const invalid = "Check the required fields and try again.";
const unavailable = "This record is unavailable in your workspace.";
const maxTasks = 1000;

// True only for real calendar dates in 1900-9999 (rejects e.g. 2026-02-31).
function validDate(value: string) {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 1900 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const taskColumns = `t.id, t.course_id, c.course_code, t.title, t.due_date::text AS due_date,
  t.done, t.position, t.created_at, t.updated_at`;
const taskFrom = `FROM lms.planner_tasks t LEFT JOIN lms.courses c ON c.id = t.course_id`;

// Courses the caller may attach tasks to.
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

async function findTask(db: Pool | PoolClient, id: string, user: User, lock = false) {
  const { rows } = await db.query(
    `SELECT ${taskColumns} ${taskFrom}
     WHERE t.id = $1::uuid AND t.owner_id = $2::uuid${lock ? " FOR UPDATE OF t" : ""}`,
    [id, user.id],
  );
  return rows[0] as Record<string, unknown> | undefined;
}

export function registerPlanner(app: FastifyInstance, pool: Pool) {
  app.register(
    async (planner) => {
      planner.decorateRequest("plannerUser", null);
      planner.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.plannerUser = user;
      });

      planner.get("/", async (request) => {
        const user = request.plannerUser!;
        return transaction(pool, async (db) => {
          await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
          const tasks = await db.query(
            `SELECT ${taskColumns} ${taskFrom}
             WHERE t.owner_id = $1::uuid
             ORDER BY t.done, t.position, t.created_at, t.id LIMIT 1000`,
            [user.id],
          );
          const deadlines =
            user.role === "Student"
              ? await db.query(
                  `SELECT a.id AS activity_id, c.id AS course_id, c.course_code, a.title,
                     a.due_date,
                     EXISTS (SELECT 1 FROM lms.submissions s
                             WHERE s.activity_id = a.id AND s.student_id = $1::uuid) AS submitted
                   FROM lms.activities a
                   JOIN lms.courses c ON c.id = a.course_id AND c.status = 'Active'
                   WHERE a.status = 'Active'
                     AND a.due_date >= now() AND a.due_date <= now() + interval '30 days'
                     AND EXISTS (SELECT 1 FROM lms.enrollments e
                                 WHERE e.course_id = c.id AND e.student_id = $1::uuid
                                   AND e.status = 'Active')
                   ORDER BY a.due_date, a.id LIMIT 500`,
                  [user.id],
                )
              : { rows: [] };
          return {
            tasks: tasks.rows,
            deadlines: deadlines.rows,
            courses: await attachableCourses(db, user),
          };
        });
      });

      planner.post<{ Body: TaskBody }>(
        "/",
        { schema: { body: createBody } },
        async (request, reply) => {
          const user = request.plannerUser!;
          const body = request.body;
          const title = body.title!.trim();
          const dueDate = body.due_date ?? null;
          if (!title || (dueDate !== null && !validDate(dueDate)))
            return reject(reply, 400, invalid);
          const courseId = body.course_id ?? null;
          const created = await transaction(pool, async (db) => {
            const owner = await db.query(
              // FOR UPDATE serialises one user's creates so the cap and position cannot be raced.
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR UPDATE",
              [user.id],
            );
            if (!owner.rowCount) return null;
            const total = await db.query<{ count: string; next: number }>(
              `SELECT count(*) AS count, coalesce(max(position), -1) + 1 AS next
               FROM lms.planner_tasks WHERE owner_id = $1::uuid`,
              [user.id],
            );
            if (Number(total.rows[0]!.count) >= maxTasks) return "limit" as const;
            if (courseId !== null) {
              const allowed = await attachableCourses(db, user);
              if (!allowed.some((c) => c.id === courseId)) return null;
            }
            const { rows } = await db.query<{ id: string }>(
              `INSERT INTO lms.planner_tasks (owner_id, course_id, title, due_date, position)
               VALUES ($1, $2, $3, $4::date, $5) RETURNING id`,
              [user.id, courseId, title, dueDate, total.rows[0]!.next],
            );
            return findTask(db, rows[0]!.id, user);
          });
          if (created === "limit")
            return reject(reply, 422, "You have reached the limit of 1000 tasks.");
          if (!created) return reject(reply, 404, unavailable);
          return reply.code(201).send(created);
        },
      );

      planner.put<{ Body: { ids: string[] } }>(
        "/order",
        // Up to 1000 ids (~40 bytes each) exceed the global 32 KiB body limit.
        { bodyLimit: 65536, schema: { body: orderBody } },
        async (request, reply) => {
          const user = request.plannerUser!;
          const ids = request.body.ids.map((id) => id.toLowerCase());
          if (new Set(ids).size !== ids.length) return reject(reply, 400, invalid);
          const ok = await transaction(pool, async (db) => {
            const owner = await db.query(
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR UPDATE",
              [user.id],
            );
            if (!owner.rowCount) return "missing" as const;
            const owned = await db.query<{ id: string }>(
              "SELECT id FROM lms.planner_tasks WHERE owner_id = $1::uuid",
              [user.id],
            );
            if (owned.rows.length !== ids.length) return "mismatch" as const;
            const ownedIds = new Set(owned.rows.map((r) => r.id));
            if (!ids.every((id) => ownedIds.has(id))) return "mismatch" as const;
            await db.query(
              `UPDATE lms.planner_tasks t SET position = o.pos - 1, updated_at = now()
               FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, pos)
               WHERE t.id = o.id AND t.owner_id = $1::uuid`,
              [user.id, ids],
            );
            return "ok" as const;
          });
          if (ok === "missing") return reject(reply, 404, unavailable);
          if (ok === "mismatch") return reject(reply, 400, invalid);
          return reply.code(204).send();
        },
      );

      planner.patch<{ Params: IdParams; Body: TaskBody }>(
        "/:id",
        { schema: { params: idParams, body: patchBody } },
        async (request, reply) => {
          const user = request.plannerUser!;
          const body = request.body;
          const has = (key: keyof TaskBody) => Object.hasOwn(body, key);
          if ((has("title") && !body.title!.trim()) || (body.due_date && !validDate(body.due_date)))
            return reject(reply, 400, invalid);
          const result = await transaction(pool, async (db) => {
            const owner = await db.query(
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
              [user.id],
            );
            if (!owner.rowCount) return undefined;
            if (!(await findTask(db, request.params.id, user, true))) return undefined;
            if (
              has("course_id") &&
              body.course_id &&
              !(await attachableCourses(db, user)).some((c) => c.id === body.course_id)
            )
              return undefined;
            await db.query(
              `UPDATE lms.planner_tasks SET
                 title = CASE WHEN $3::boolean THEN $4::text ELSE title END,
                 due_date = CASE WHEN $5::boolean THEN $6::date ELSE due_date END,
                 course_id = CASE WHEN $7::boolean THEN $8::uuid ELSE course_id END,
                 done = CASE WHEN $9::boolean THEN $10::boolean ELSE done END,
                 updated_at = now()
               WHERE id = $1::uuid AND owner_id = $2::uuid`,
              [
                request.params.id,
                user.id,
                has("title"),
                body.title?.trim() ?? null,
                has("due_date"),
                body.due_date ?? null,
                has("course_id"),
                body.course_id ?? null,
                has("done"),
                body.done ?? null,
              ],
            );
            return findTask(db, request.params.id, user);
          });
          if (!result) return reject(reply, 404, unavailable);
          return result;
        },
      );

      planner.delete<{ Params: IdParams }>(
        "/:id",
        { schema: { params: idParams } },
        async (request, reply) => {
          const { rowCount } = await pool.query(
            "DELETE FROM lms.planner_tasks WHERE id = $1::uuid AND owner_id = $2::uuid",
            [request.params.id, request.plannerUser!.id],
          );
          if (!rowCount) return reject(reply, 404, unavailable);
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/planner" },
  );
}
