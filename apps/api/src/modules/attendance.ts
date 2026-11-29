import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    attendanceUser: User | null;
  }
}

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const isoDate = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const object = (properties: object, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const idParams = object({ id: uuid }, ["id"]);
const dayQuery = object({ date: isoDate }, ["date"]);
const statuses = ["Present", "Late", "Absent", "Excused"] as const;
type Status = (typeof statuses)[number];
const saveBody = object(
  {
    session_date: isoDate,
    records: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      items: object(
        {
          student_id: uuid,
          status: { type: "string", enum: statuses },
          remarks: { anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }] },
        },
        ["student_id", "status"],
      ),
    },
  },
  ["session_date", "records"],
);

type IdParams = { id: string };
type SaveBody = {
  session_date: string;
  records: { student_id: string; status: Status; remarks?: string | null }[];
};

const invalid = "Check the required fields and try again.";
const unavailable = "This record is unavailable in your workspace.";

// True only for real calendar dates such as 2026-02-28, never 2026-02-31.
function realDate(value: string) {
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function notStaff(reply: FastifyReply) {
  return reject(reply, 403, "Instructor or administrator access is required.");
}

export function registerAttendance(app: FastifyInstance, pool: Pool) {
  app.register(
    async (attendance) => {
      attendance.decorateRequest("attendanceUser", null);
      attendance.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.attendanceUser = user;
      });

      const staffOnly = async (request: { attendanceUser: User | null }, reply: FastifyReply) => {
        if (request.attendanceUser?.role === "Student") return notStaff(reply);
      };
      const instructorOnly = async (
        request: { attendanceUser: User | null },
        reply: FastifyReply,
      ) => {
        const role = request.attendanceUser?.role;
        if (role === "Student") return notStaff(reply);
        if (role !== "Instructor")
          return reject(reply, 403, "Administrators have read-only access to attendance.");
      };
      const studentOnly = async (request: { attendanceUser: User | null }, reply: FastifyReply) => {
        if (request.attendanceUser?.role !== "Student")
          return reject(reply, 403, "Student access is required.");
      };

      // Own Active course for instructors; any Active course for administrators.
      const findCourse = async (db: Pool, id: string, user: User) => {
        const { rows } = await db.query<{ id: string; code: string; title: string }>(
          `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
           WHERE c.id = $1::uuid AND c.status = 'Active'
             AND ($2::text = 'Administrator' OR ($2::text = 'Instructor' AND c.instructor_id = $3::uuid))`,
          [id, user.role, user.id],
        );
        return rows[0];
      };

      attendance.get<{ Params: IdParams; Querystring: { date: string } }>(
        "/courses/:id",
        { onRequest: staffOnly, schema: { params: idParams, querystring: dayQuery } },
        async (request, reply) => {
          const user = request.attendanceUser!;
          const { date } = request.query;
          if (!realDate(date)) return reject(reply, 400, invalid);
          const course = await findCourse(pool, request.params.id, user);
          if (!course) return reject(reply, 404, unavailable);
          const { rows } = await pool.query(
            `SELECT u.id, u.name, a.status, a.remarks
             FROM lms.enrollments e
             JOIN lms.users u ON u.id = e.student_id
             LEFT JOIN lms.attendance a
               ON a.course_id = e.course_id AND a.student_id = e.student_id
              AND a.session_date = $2::date
             WHERE e.course_id = $1::uuid AND e.status = 'Active'
             ORDER BY u.name, u.id`,
            [course.id, date],
          );
          return { course, date, students: rows };
        },
      );

      attendance.put<{ Params: IdParams; Body: SaveBody }>(
        "/courses/:id",
        // A full 500-student roster exceeds the global 32 KiB body limit.
        {
          bodyLimit: 131072,
          onRequest: instructorOnly,
          schema: { params: idParams, body: saveBody },
        },
        async (request, reply) => {
          const user = request.attendanceUser!;
          const { session_date: date, records } = request.body;
          if (!realDate(date)) return reject(reply, 400, invalid);
          const limit = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);
          if (date > limit)
            return reject(reply, 400, "Attendance cannot be recorded for a future date.");
          const ids = records.map((record) => record.student_id.toLowerCase());
          if (new Set(ids).size !== ids.length) return reject(reply, 400, invalid);
          const saved = await transaction(pool, async (db) => {
            const locked = await db.query(
              `SELECT 1 FROM lms.courses WHERE id = $1::uuid AND status = 'Active'
                 AND instructor_id = $2::uuid FOR SHARE`,
              [request.params.id, user.id],
            );
            if (!locked.rowCount) return "missing" as const;
            const enrolled = await db.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM lms.enrollments
               WHERE course_id = $1::uuid AND status = 'Active' AND student_id = ANY($2::uuid[])`,
              [request.params.id, ids],
            );
            if (enrolled.rows[0]?.count !== ids.length) return "students" as const;
            await db.query(
              `INSERT INTO lms.attendance
                 (course_id, student_id, session_date, status, remarks, recorded_by)
               SELECT $1::uuid, r.student_id, $2::date, r.status, r.remarks, $3::uuid
               FROM unnest($4::uuid[], $5::text[], $6::text[]) AS r(student_id, status, remarks)
               ON CONFLICT (course_id, student_id, session_date) DO UPDATE SET
                 status = EXCLUDED.status, remarks = EXCLUDED.remarks,
                 recorded_by = EXCLUDED.recorded_by, recorded_at = now()`,
              [
                request.params.id,
                date,
                user.id,
                ids,
                records.map((record) => record.status),
                records.map((record) => record.remarks?.trim() || null),
              ],
            );
            return "ok" as const;
          });
          if (saved === "missing") return reject(reply, 404, unavailable);
          if (saved === "students") return reject(reply, 400, invalid);
          return reply.code(204).send();
        },
      );

      attendance.get<{ Params: IdParams }>(
        "/courses/:id/summary",
        { onRequest: staffOnly, schema: { params: idParams } },
        async (request, reply) => {
          const user = request.attendanceUser!;
          const course = await findCourse(pool, request.params.id, user);
          if (!course) return reject(reply, 404, unavailable);
          const sessions = await pool.query<{ sessions: number }>(
            `SELECT count(DISTINCT session_date)::int AS sessions
             FROM lms.attendance WHERE course_id = $1::uuid`,
            [course.id],
          );
          const total = sessions.rows[0]?.sessions ?? 0;
          const students = await pool.query(
            `SELECT u.id, u.name,
               count(*) FILTER (WHERE a.status = 'Present')::int AS present,
               count(*) FILTER (WHERE a.status = 'Late')::int AS late,
               count(*) FILTER (WHERE a.status = 'Absent')::int AS absent,
               count(*) FILTER (WHERE a.status = 'Excused')::int AS excused,
               CASE WHEN $2::int = 0 THEN NULL
                 ELSE round(count(*) FILTER (WHERE a.status IN ('Present', 'Late'))::numeric
                            / $2::int, 2)::text END AS rate
             FROM lms.enrollments e
             JOIN lms.users u ON u.id = e.student_id
             LEFT JOIN lms.attendance a
               ON a.course_id = e.course_id AND a.student_id = e.student_id
             WHERE e.course_id = $1::uuid AND e.status = 'Active'
             GROUP BY u.id, u.name
             ORDER BY u.name, u.id`,
            [course.id, total],
          );
          return { sessions: total, students: students.rows };
        },
      );

      attendance.get("/mine", { onRequest: studentOnly }, async (request) => {
        const user = request.attendanceUser!;
        const courses = await pool.query<{
          course_id: string;
          course_code: string;
          course_name: string;
        }>(
          `SELECT c.id AS course_id, c.course_code, c.course_name
           FROM lms.enrollments e JOIN lms.courses c ON c.id = e.course_id
           WHERE e.student_id = $1::uuid AND e.status = 'Active' AND c.status = 'Active'
           ORDER BY c.course_code, c.id`,
          [user.id],
        );
        const rows = await pool.query<{
          course_id: string;
          session_date: string;
          status: Status;
          remarks: string | null;
        }>(
          `SELECT a.course_id, to_char(a.session_date, 'YYYY-MM-DD') AS session_date,
                  a.status, a.remarks
           FROM lms.attendance a
           JOIN lms.enrollments e ON e.course_id = a.course_id AND e.student_id = a.student_id
           JOIN lms.courses c ON c.id = a.course_id
           WHERE a.student_id = $1::uuid AND e.status = 'Active' AND c.status = 'Active'
           ORDER BY a.session_date DESC`,
          [user.id],
        );
        return courses.rows.map((course) => {
          const records = rows.rows
            .filter((row) => row.course_id === course.course_id)
            .map(({ session_date, status, remarks }) => ({ session_date, status, remarks }));
          const count = (status: Status) => records.filter((r) => r.status === status).length;
          return {
            ...course,
            present: count("Present"),
            late: count("Late"),
            absent: count("Absent"),
            excused: count("Excused"),
            records,
          };
        });
      });
    },
    { prefix: "/attendance" },
  );
}
