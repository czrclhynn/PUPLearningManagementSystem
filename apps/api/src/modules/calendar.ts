import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    calendarUser: User | null;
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
const dateTime = {
  type: "string",
  maxLength: 40,
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}:\\d{2})$",
};
const titleSchema = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" };
const eventFields = {
  title: titleSchema,
  starts_at: dateTime,
  ends_at: { anyOf: [dateTime, { type: "null" }] },
  notes: { anyOf: [{ type: "string", maxLength: 2000 }, { type: "null" }] },
  kind: { type: "string", enum: ["study", "reminder", "personal"] },
  course_id: { anyOf: [uuid, { type: "null" }] },
};
const idParams = object({ id: uuid }, ["id"]);
const rangeQuery = object({ from: dateTime, to: dateTime }, ["from", "to"]);
const createBody = object(eventFields, ["title", "starts_at"]);
const patchBody = object(eventFields, [], { minProperties: 1 });

type IdParams = { id: string };
type RangeQuery = { from: string; to: string };
type EventBody = {
  title?: string;
  starts_at?: string;
  ends_at?: string | null;
  notes?: string | null;
  kind?: "study" | "reminder" | "personal";
  course_id?: string | null;
};

const maxSpanMs = 100 * 24 * 3600 * 1000;
const invalid = "Check the required fields and try again.";
const unavailable = "This record is unavailable in your workspace.";

const eventColumns = `'personal'::text AS source, e.kind, e.id::text AS id, e.title,
  e.starts_at, e.ends_at, e.notes, e.course_id, c.course_code,
  NULL::uuid AS activity_id, NULL::boolean AS submitted`;
const eventFrom = `FROM lms.calendar_events e LEFT JOIN lms.courses c ON c.id = e.course_id`;

const minMs = Date.UTC(1900, 0, 1);
const maxMs = Date.UTC(10000, 0, 1);
const maxEvents = 2000;

// NaN for unparseable, out-of-range or non-existent calendar dates (e.g. 2026-02-31).
function toMs(value: string) {
  const ms = Date.parse(value);
  if (Number.isNaN(ms) || ms < minMs || ms >= maxMs) return Number.NaN;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate())
    return Number.NaN;
  return ms;
}
const cleanNotes = (value: string | null | undefined) => (value?.trim() ? value : null);

// Courses the caller may attach events to.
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

async function findEvent(db: PoolClient, id: string, user: User, lock = false) {
  const { rows } = await db.query(
    `SELECT ${eventColumns} ${eventFrom}
     WHERE e.id = $1::uuid AND e.owner_id = $2::uuid${lock ? " FOR UPDATE OF e" : ""}`,
    [id, user.id],
  );
  type Found = Record<string, unknown> & { starts_at: Date; ends_at: Date | null };
  return rows[0] as Found | undefined;
}

export function registerCalendar(app: FastifyInstance, pool: Pool) {
  app.register(
    async (calendar) => {
      calendar.decorateRequest("calendarUser", null);
      calendar.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        if (user.role === "Administrator")
          return reject(reply, 403, "The calendar is available to students and instructors.");
        request.calendarUser = user;
      });

      calendar.get<{ Querystring: RangeQuery }>(
        "/",
        { schema: { querystring: rangeQuery } },
        async (request, reply) => {
          const user = request.calendarUser!;
          const from = toMs(request.query.from);
          const to = toMs(request.query.to);
          if (Number.isNaN(from) || Number.isNaN(to) || to <= from || to - from > maxSpanMs)
            return reject(reply, 400, invalid);
          const fromIso = new Date(from).toISOString();
          const toIso = new Date(to).toISOString();
          return transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const deadlines = await db.query(
              `SELECT 'activity'::text AS source, 'deadline'::text AS kind,
                 'activity:' || a.id::text AS id, a.title, a.due_date AS starts_at,
                 NULL::timestamptz AS ends_at, NULL::text AS notes, c.id AS course_id,
                 c.course_code, a.id AS activity_id,
                 CASE WHEN $2::text = 'Student'
                   THEN EXISTS (SELECT 1 FROM lms.submissions s
                                WHERE s.activity_id = a.id AND s.student_id = $1::uuid)
                   ELSE NULL END AS submitted
               FROM lms.activities a JOIN lms.courses c ON c.id = a.course_id
               WHERE a.status = 'Active' AND a.due_date >= $3::timestamptz
                 AND a.due_date < $4::timestamptz
                 AND (
                   ($2::text = 'Instructor' AND c.instructor_id = $1::uuid)
                   OR ($2::text = 'Student' AND c.status = 'Active' AND EXISTS (
                     SELECT 1 FROM lms.enrollments e
                     WHERE e.course_id = c.id AND e.student_id = $1::uuid
                       AND e.status = 'Active')))
               ORDER BY a.due_date, a.id LIMIT 1000`,
              [user.id, user.role, fromIso, toIso],
            );
            const personal = await db.query(
              `SELECT ${eventColumns} ${eventFrom}
               WHERE e.owner_id = $1::uuid AND e.starts_at < $3::timestamptz
                 AND coalesce(e.ends_at, e.starts_at) >= $2::timestamptz
               ORDER BY e.starts_at, e.id LIMIT 1000`,
              [user.id, fromIso, toIso],
            );
            const items = [...deadlines.rows, ...personal.rows].sort(
              (a, b) => (a.starts_at as Date).getTime() - (b.starts_at as Date).getTime(),
            );
            return { items, courses: await attachableCourses(db, user) };
          });
        },
      );

      calendar.post<{ Body: EventBody }>(
        "/events",
        { schema: { body: createBody } },
        async (request, reply) => {
          const user = request.calendarUser!;
          const body = request.body;
          const title = body.title!.trim();
          const startsMs = toMs(body.starts_at!);
          const endsMs = body.ends_at ? toMs(body.ends_at) : null;
          if (!title || Number.isNaN(startsMs) || (endsMs !== null && Number.isNaN(endsMs)))
            return reject(reply, 400, invalid);
          if (endsMs !== null && endsMs < startsMs) return reject(reply, 400, invalid);
          const notes = cleanNotes(body.notes);
          const courseId = body.course_id ?? null;
          const created = await transaction(pool, async (db) => {
            const owner = await db.query(
              // FOR UPDATE serialises one user's creates so the event cap cannot be raced.
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR UPDATE",
              [user.id],
            );
            if (!owner.rowCount) return null;
            const total = await db.query<{ count: string }>(
              "SELECT count(*) FROM lms.calendar_events WHERE owner_id = $1::uuid",
              [user.id],
            );
            if (Number(total.rows[0]!.count) >= maxEvents) return "limit" as const;
            if (courseId !== null) {
              const allowed = await attachableCourses(db, user);
              if (!allowed.some((c) => c.id === courseId)) return null;
            }
            const { rows } = await db.query<{ id: string }>(
              `INSERT INTO lms.calendar_events
                 (owner_id, course_id, title, notes, starts_at, ends_at, kind)
               VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7) RETURNING id`,
              [
                user.id,
                courseId,
                title,
                notes,
                new Date(startsMs).toISOString(),
                endsMs === null ? null : new Date(endsMs).toISOString(),
                body.kind ?? "study",
              ],
            );
            return findEvent(db, rows[0]!.id, user);
          });
          if (created === "limit")
            return reject(reply, 422, "You have reached the limit of 2000 personal events.");
          if (!created) return reject(reply, 404, unavailable);
          return reply.code(201).send(created);
        },
      );

      calendar.patch<{ Params: IdParams; Body: EventBody }>(
        "/events/:id",
        { schema: { params: idParams, body: patchBody } },
        async (request, reply) => {
          const user = request.calendarUser!;
          const body = request.body;
          const has = (key: keyof EventBody) => Object.hasOwn(body, key);
          if (
            (has("title") && !body.title!.trim()) ||
            (has("starts_at") && Number.isNaN(toMs(body.starts_at!))) ||
            (body.ends_at && Number.isNaN(toMs(body.ends_at)))
          )
            return reject(reply, 400, invalid);
          const result = await transaction(pool, async (db) => {
            const owner = await db.query(
              "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
              [user.id],
            );
            if (!owner.rowCount) return { status: 404 as const };
            const existing = await findEvent(db, request.params.id, user, true);
            if (!existing) return { status: 404 as const };
            const startsAt = has("starts_at")
              ? new Date(toMs(body.starts_at!))
              : existing.starts_at;
            const endsAt = has("ends_at")
              ? body.ends_at
                ? new Date(toMs(body.ends_at))
                : null
              : existing.ends_at;
            if (endsAt && endsAt.getTime() < startsAt.getTime()) return { status: 400 as const };
            if (
              has("course_id") &&
              body.course_id &&
              !(await attachableCourses(db, user)).some((c) => c.id === body.course_id)
            )
              return { status: 404 as const };
            const notes = has("notes") ? cleanNotes(body.notes) : undefined;
            await db.query(
              `UPDATE lms.calendar_events SET
                 title = CASE WHEN $3::boolean THEN $4::text ELSE title END,
                 starts_at = $5::timestamptz,
                 ends_at = $6::timestamptz,
                 notes = CASE WHEN $7::boolean THEN $8::text ELSE notes END,
                 kind = COALESCE($9::text, kind),
                 course_id = CASE WHEN $10::boolean THEN $11::uuid ELSE course_id END,
                 updated_at = now()
               WHERE id = $1::uuid AND owner_id = $2::uuid`,
              [
                request.params.id,
                user.id,
                has("title"),
                body.title?.trim() ?? null,
                startsAt.toISOString(),
                endsAt ? endsAt.toISOString() : null,
                notes !== undefined,
                notes ?? null,
                body.kind ?? null,
                has("course_id"),
                body.course_id ?? null,
              ],
            );
            return { status: 200 as const, row: await findEvent(db, request.params.id, user) };
          });
          if (result.status === 400) return reject(reply, 400, invalid);
          if (result.status === 404 || !result.row) return reject(reply, 404, unavailable);
          return result.row;
        },
      );

      calendar.delete<{ Params: IdParams }>(
        "/events/:id",
        { schema: { params: idParams } },
        async (request, reply) => {
          const { rowCount } = await pool.query(
            "DELETE FROM lms.calendar_events WHERE id = $1::uuid AND owner_id = $2::uuid",
            [request.params.id, request.calendarUser!.id],
          );
          if (!rowCount) return reject(reply, 404, unavailable);
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/calendar" },
  );
}
