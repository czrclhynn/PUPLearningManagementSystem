import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { parseCsv } from "../csv.js";
import { ensureCategories } from "../grading.js";
import { hashPassword, validPassword } from "../password.js";
import { currentUser, reject } from "./auth.js";

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const statusField = { type: "string", enum: ["Active", "Inactive"] };
const roleField = { type: "string", enum: ["Student", "Instructor"] };
const passwordField = { type: "string", minLength: 12, maxLength: 128 };
const nameField = { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" };
const userFields = {
  name: nameField,
  email: { type: "string", maxLength: 254, pattern: "^\\s*[^\\s@]+@[^\\s@]+\\.[^\\s@]+\\s*$" },
  password: passwordField,
  status: statusField,
};
const courseFields = {
  course_code: { type: "string", minLength: 1, maxLength: 32, pattern: "\\S" },
  course_name: nameField,
  description: { type: "string", maxLength: 4000 },
  instructor_id: uuid,
  status: statusField,
  term_id: { anyOf: [uuid, { type: "null" }] },
};
const enrollmentFields = { student_id: uuid, course_id: uuid };
const uuidPattern = "[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}";
const searchField = { type: "string", maxLength: 100 };
const pageFields = {
  q: searchField,
  page: { type: "string", pattern: "^([1-9][0-9]{0,3}|10000)$" },
  pageSize: { type: "string", pattern: "^([1-9][0-9]?|100)$" },
};
const listQuery = (properties: object) => ({
  type: "object",
  properties: { ...pageFields, ...properties },
  additionalProperties: false,
});
const importOptions = {
  bodyLimit: 2 * 1048576 + 4096,
  schema: {
    body: {
      type: "object",
      properties: {
        csv: { type: "string", minLength: 1, maxLength: 1048576 },
        dry_run: { type: "boolean" },
      },
      required: ["csv"],
      additionalProperties: false,
    },
  },
};
type ImportBody = { csv: string; dry_run?: boolean };
const maxImportRows = 2000;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: uuid },
  additionalProperties: false,
};
const body = (properties: object, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
type Status = "Active" | "Inactive";
type IdParams = { id: string };
type AccountInput = { name: string; email: string; password?: string; status: Status };
type CourseInput = {
  course_code: string;
  course_name: string;
  description?: string;
  instructor_id: string;
  status: Status;
  term_id?: string | null;
};
type EnrollmentInput = { student_id: string; course_id: string };
type ListQuery = { q?: string; page?: string; pageSize?: string };
type ImportResult = {
  created: number;
  skipped: { row: number; email: string; reason: string }[];
  errors: { row: number; reason: string }[];
};

// Thrown inside a transaction to roll it back while still returning the computed result.
class DryRun {
  constructor(readonly result: ImportResult) {}
}

async function runImport(
  pool: Pool,
  dryRun: boolean,
  work: (db: PoolClient) => Promise<ImportResult>,
) {
  try {
    return await transaction(pool, async (db) => {
      const result = await work(db);
      if (dryRun) throw new DryRun(result);
      return result;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    throw error;
  }
}

/** Parses a CSV whose header must contain exactly the expected columns, in any order. */
function readTable(csv: string, columns: string[]) {
  if (Buffer.byteLength(csv) > 1048576) return { problem: "The CSV file is larger than 1 MB." };
  const records = parseCsv(csv);
  if (!records?.length) return { problem: "The CSV file could not be read." };
  const header = records[0]!.map((cell) => cell.trim().toLowerCase());
  if (header.length !== columns.length || !columns.every((name) => header.includes(name)))
    return { problem: `The first row must be the header: ${columns.join(",")}.` };
  if (records.length - 1 > maxImportRows)
    return { problem: `Import at most ${maxImportRows} rows at a time.` };
  const rows: { row: number; values: Record<string, string> }[] = [];
  const errors: ImportResult["errors"] = [];
  records.slice(1).forEach((record, index) => {
    const row = index + 2;
    if (record.length !== header.length) {
      errors.push({ row, reason: `Expected ${header.length} columns.` });
      return;
    }
    rows.push({ row, values: Object.fromEntries(header.map((name, i) => [name, record[i]!])) });
  });
  return { rows, errors };
}

function pageOf(query: ListQuery) {
  const pageSize = Number(query.pageSize ?? 25);
  const page = Number(query.page ?? 1);
  return { page, pageSize, offset: (page - 1) * pageSize };
}

const escapeLike = (value: string) => `%${value.trim().replace(/[\\%_]/g, "\\$&")}%`;

async function paged(
  pool: Pool,
  query: ListQuery,
  parts: { select: string; from: string; where: string[]; params: unknown[]; order: string },
) {
  const { page, pageSize, offset } = pageOf(query);
  const where = parts.where.length ? ` WHERE ${parts.where.join(" AND ")}` : "";
  return transaction(pool, async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const total = await db.query<{ total: number }>(
      `SELECT count(*)::int AS total ${parts.from}${where}`,
      parts.params,
    );
    const items = await db.query(
      `SELECT ${parts.select} ${parts.from}${where} ORDER BY ${parts.order}
       LIMIT $${parts.params.length + 1} OFFSET $${parts.params.length + 2}`,
      [...parts.params, pageSize, offset],
    );
    return { items: items.rows, total: total.rows[0]?.total ?? 0, page, pageSize };
  });
}

async function canEnroll(db: PoolClient, studentId: string, courseId: string) {
  const student = await db.query(
    "SELECT 1 FROM lms.users WHERE id = $1 AND role = 'Student' AND status = 'Active' FOR SHARE",
    [studentId],
  );
  if (!student.rowCount) return false;
  const course = await db.query(
    "SELECT 1 FROM lms.courses WHERE id = $1 AND status = 'Active' FOR SHARE",
    [courseId],
  );
  return !!course.rowCount;
}

export function registerAdmin(app: FastifyInstance, pool: Pool) {
  app.register(
    async (admin) => {
      admin.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        if (user.role !== "Administrator")
          return reject(reply, 403, "Administrator access is required.");
      });

      admin.get("/dashboard", async () =>
        transaction(pool, async (db) => {
          await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
          const stats = await db.query(`
        SELECT count(*)::int AS users, count(*) FILTER (WHERE status = 'Active')::int AS active_users,
           count(*) FILTER (WHERE role = 'Student')::int AS students,
           count(*) FILTER (WHERE role = 'Student' AND status = 'Active')::int AS active_students,
           count(*) FILTER (WHERE role = 'Instructor')::int AS instructors,
           count(*) FILTER (WHERE role = 'Instructor' AND status = 'Active')::int AS active_instructors,
           count(*) FILTER (WHERE role = 'Administrator')::int AS administrators,
           count(*) FILTER (WHERE role = 'Administrator' AND status = 'Active')::int AS active_administrators,
           (SELECT count(*)::int FROM lms.courses) AS courses,
           (SELECT count(*)::int FROM lms.courses WHERE status = 'Active') AS active_courses,
           (SELECT count(*)::int FROM lms.enrollments) AS enrollments,
           (SELECT count(*)::int FROM lms.enrollments e
              JOIN lms.users u ON u.id = e.student_id JOIN lms.courses c ON c.id = e.course_id
              WHERE e.status = 'Active' AND u.status = 'Active' AND c.status = 'Active') AS active_enrollments
        FROM lms.users
      `);
          const accounts = await db.query(
            "SELECT id, name, email, role, status, instructor_approval FROM lms.users ORDER BY lower(name), id",
          );
          const courses = await db.query(`
        SELECT c.id, c.course_code, c.course_name, c.description, c.instructor_id, c.status,
          u.name AS instructor_name, u.status AS instructor_status,
          c.term_id, t.name AS term_name
        FROM lms.courses c JOIN lms.users u ON u.id = c.instructor_id
          LEFT JOIN lms.terms t ON t.id = c.term_id ORDER BY c.course_code
      `);
          const enrollments = await db.query(`
        SELECT e.id, e.student_id, e.course_id, e.enrollment_date, e.status,
          u.name AS student_name, c.course_code, c.course_name,
          u.status AS student_status, c.status AS course_status
        FROM lms.enrollments e JOIN lms.users u ON u.id = e.student_id
          JOIN lms.courses c ON c.id = e.course_id ORDER BY e.enrollment_date DESC, e.id
      `);
          const signIns = await db.query(`
        SELECT to_char(day, 'YYYY-MM-DD') AS day, count(u.id)::int AS accounts
        FROM generate_series(current_date - 6, current_date, interval '1 day') AS dates(day)
        LEFT JOIN lms.users u ON u.last_login_at >= day AND u.last_login_at < day + interval '1 day'
        GROUP BY day ORDER BY day
      `);
          const recent = await db.query(`
        SELECT * FROM (
          SELECT id, 'Account' AS kind, name AS label, status, updated_at FROM lms.users
          UNION ALL
          SELECT id, 'Course', course_code || ' · ' || course_name, status, updated_at FROM lms.courses
          UNION ALL
          SELECT e.id, 'Enrollment', u.name || ' · ' || c.course_code, e.status, e.updated_at
          FROM lms.enrollments e JOIN lms.users u ON u.id = e.student_id
            JOIN lms.courses c ON c.id = e.course_id
        ) AS changes ORDER BY updated_at DESC, id LIMIT 8
      `);
          return {
            stats: stats.rows[0],
            accounts: accounts.rows,
            courses: courses.rows,
            enrollments: enrollments.rows,
            signIns: signIns.rows,
            recent: recent.rows,
          };
        }),
      );

      admin.get<{ Querystring: ListQuery & { role?: string; status?: Status } }>(
        "/accounts",
        {
          schema: {
            querystring: listQuery({
              role: { type: "string", enum: ["Student", "Instructor", "Administrator"] },
              status: statusField,
            }),
          },
        },
        async (request) => {
          const { q, role, status } = request.query;
          const where: string[] = [];
          const params: unknown[] = [];
          if (q?.trim()) {
            params.push(escapeLike(q));
            where.push(`(u.name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
          }
          if (role) where.push(`u.role = $${params.push(role)}`);
          if (status) where.push(`u.status = $${params.push(status)}`);
          return paged(pool, request.query, {
            select: "u.id, u.name, u.email, u.role, u.status, u.instructor_approval",
            from: "FROM lms.users u",
            where,
            params,
            order: "lower(u.name), u.id",
          });
        },
      );

      admin.get<{ Querystring: ListQuery & { status?: Status; termId?: string } }>(
        "/courses",
        {
          schema: {
            querystring: listQuery({
              status: statusField,
              termId: { type: "string", pattern: `^(all|${uuidPattern})$` },
            }),
          },
        },
        async (request) => {
          const { q, status, termId } = request.query;
          const where: string[] = [];
          const params: unknown[] = [];
          if (q?.trim()) {
            params.push(escapeLike(q));
            where.push(
              `(c.course_code ILIKE $${params.length} OR c.course_name ILIKE $${params.length})`,
            );
          }
          if (status) where.push(`c.status = $${params.push(status)}`);
          if (termId && termId !== "all") where.push(`c.term_id = $${params.push(termId)}::uuid`);
          return paged(pool, request.query, {
            select: `c.id, c.course_code, c.course_name, c.description, c.instructor_id, c.status,
              u.name AS instructor_name, u.status AS instructor_status, c.term_id, t.name AS term_name`,
            from: `FROM lms.courses c JOIN lms.users u ON u.id = c.instructor_id
              LEFT JOIN lms.terms t ON t.id = c.term_id`,
            where,
            params,
            order: "c.course_code, c.id",
          });
        },
      );

      admin.get<{ Querystring: ListQuery & { status?: Status; courseId?: string } }>(
        "/enrollments",
        {
          schema: {
            querystring: listQuery({ status: statusField, courseId: uuid }),
          },
        },
        async (request) => {
          const { q, status, courseId } = request.query;
          const where: string[] = [];
          const params: unknown[] = [];
          if (q?.trim()) {
            params.push(escapeLike(q));
            const like = `$${params.length}`;
            where.push(
              `(u.name ILIKE ${like} OR u.email ILIKE ${like} OR c.course_code ILIKE ${like} OR c.course_name ILIKE ${like})`,
            );
          }
          if (status) where.push(`e.status = $${params.push(status)}`);
          if (courseId) where.push(`e.course_id = $${params.push(courseId)}::uuid`);
          return paged(pool, request.query, {
            select: `e.id, e.student_id, e.course_id, e.enrollment_date, e.status,
              u.name AS student_name, c.course_code, c.course_name,
              u.status AS student_status, c.status AS course_status`,
            from: `FROM lms.enrollments e JOIN lms.users u ON u.id = e.student_id
              JOIN lms.courses c ON c.id = e.course_id`,
            where,
            params,
            order: "e.enrollment_date DESC, e.id",
          });
        },
      );

      admin.post<{ Body: ImportBody }>(
        "/import/students",
        importOptions,
        async (request, reply) => {
          const table = readTable(request.body.csv, ["name", "email", "password"]);
          if (!table.rows) return reject(reply, 400, table.problem!);
          const dryRun = request.body.dry_run === true;
          const result: ImportResult = { created: 0, skipped: [], errors: [...table.errors] };
          const valid = new Map<string, { row: number; name: string; password: string }>();
          for (const { row, values } of table.rows) {
            const name = values.name!.trim();
            const email = values.email!.trim().toLowerCase();
            const password = values.password!;
            if (!name || name.length > 120)
              result.errors.push({ row, reason: "Name must be 1 to 120 characters." });
            else if (email.length > 254 || !emailPattern.test(email))
              result.errors.push({ row, reason: "Enter a valid email address." });
            else if (!validPassword(password))
              result.errors.push({ row, reason: "Password must be 12 to 128 characters." });
            else if (valid.has(email))
              result.skipped.push({ row, email, reason: "Duplicate email in this file." });
            else valid.set(email, { row, name, password });
          }
          const emails = [...valid.keys()];
          const known = await pool.query<{ email: string }>(
            "SELECT email FROM lms.users WHERE email = ANY($1::text[])",
            [emails],
          );
          for (const { email } of known.rows) {
            const entry = valid.get(email);
            if (!entry) continue;
            result.skipped.push({ row: entry.row, email, reason: "Email is already registered." });
            valid.delete(email);
          }
          // Hash outside the transaction, a few at a time. A dry run stores nothing.
          const entries = [...valid.entries()];
          const hashes: string[] = [];
          for (let i = 0; i < entries.length; i += 2) {
            hashes.push(
              ...(await Promise.all(
                entries
                  .slice(i, i + 2)
                  .map(([, entry]) => (dryRun ? "dry-run" : hashPassword(entry.password))),
              )),
            );
          }
          const outcome = await runImport(pool, dryRun, async (db) => {
            const inserted = entries.length
              ? await db.query<{ email: string }>(
                  `INSERT INTO lms.users (name, email, role, status, password_hash)
                   SELECT n, e, 'Student', 'Active', h
                   FROM unnest($1::text[], $2::text[], $3::text[]) AS v (n, e, h)
                   ON CONFLICT (email) DO NOTHING RETURNING email`,
                  [entries.map(([, v]) => v.name), entries.map(([email]) => email), hashes],
                )
              : { rows: [] as { email: string }[] };
            const made = new Set(inserted.rows.map((row) => row.email));
            for (const [email, entry] of entries) {
              if (made.has(email)) continue;
              const reason = "Email is already registered.";
              result.skipped.push({ row: entry.row, email, reason });
            }
            result.created = made.size;
            return result;
          });
          outcome.skipped.sort((a, b) => a.row - b.row);
          outcome.errors.sort((a, b) => a.row - b.row);
          return outcome;
        },
      );

      admin.post<{ Body: ImportBody }>(
        "/import/enrollments",
        importOptions,
        async (request, reply) => {
          const table = readTable(request.body.csv, ["email", "course_code"]);
          if (!table.rows) return reject(reply, 400, table.problem!);
          const result: ImportResult = { created: 0, skipped: [], errors: [...table.errors] };
          const pairs = new Map<string, { row: number; email: string; code: string }>();
          for (const { row, values } of table.rows) {
            const email = values.email!.trim().toLowerCase();
            const code = values.course_code!.trim().toUpperCase();
            if (email.length > 254 || !emailPattern.test(email))
              result.errors.push({ row, reason: "Enter a valid email address." });
            else if (!code || code.length > 32)
              result.errors.push({ row, reason: "Course code must be 1 to 32 characters." });
            else if (pairs.has(`${email}\n${code}`))
              result.skipped.push({ row, email, reason: "Duplicate row in this file." });
            else pairs.set(`${email}\n${code}`, { row, email, code });
          }
          const outcome = await runImport(pool, request.body.dry_run === true, async (db) => {
            const list = [...pairs.values()];
            // Same rules as canEnroll: an Active student and an Active course; locked in id order.
            const students = await db.query<{ id: string; email: string }>(
              `SELECT id, email FROM lms.users
               WHERE email = ANY($1::text[]) AND role = 'Student' AND status = 'Active'
               ORDER BY id FOR SHARE`,
              [[...new Set(list.map((p) => p.email))]],
            );
            const courses = await db.query<{ id: string; course_code: string }>(
              `SELECT id, course_code FROM lms.courses
               WHERE upper(course_code) = ANY($1::text[]) AND status = 'Active'
               ORDER BY id FOR SHARE`,
              [[...new Set(list.map((p) => p.code))]],
            );
            const studentIds = new Map(students.rows.map((s) => [s.email, s.id]));
            const courseIds = new Map(courses.rows.map((c) => [c.course_code.toUpperCase(), c.id]));
            const todo: { studentId: string; courseId: string; pair: (typeof list)[number] }[] = [];
            for (const pair of list) {
              const studentId = studentIds.get(pair.email);
              const courseId = courseIds.get(pair.code);
              if (!studentId)
                result.skipped.push({
                  row: pair.row,
                  email: pair.email,
                  reason: "No active student has this email.",
                });
              else if (!courseId)
                result.skipped.push({
                  row: pair.row,
                  email: pair.email,
                  reason: "No active course has this code.",
                });
              else todo.push({ studentId, courseId, pair });
            }
            if (todo.length) {
              const inserted = await db.query<{ student_id: string; course_id: string }>(
                `INSERT INTO lms.enrollments (student_id, course_id)
                 SELECT s, c FROM unnest($1::uuid[], $2::uuid[]) AS v (s, c)
                 ON CONFLICT (student_id, course_id) DO NOTHING RETURNING student_id, course_id`,
                [todo.map((t) => t.studentId), todo.map((t) => t.courseId)],
              );
              const made = new Set(inserted.rows.map((r) => `${r.student_id}\n${r.course_id}`));
              for (const t of todo)
                if (!made.has(`${t.studentId}\n${t.courseId}`))
                  result.skipped.push({
                    row: t.pair.row,
                    email: t.pair.email,
                    reason: "Already enrolled. Reactivate it from Enrollments if it is inactive.",
                  });
              result.created = made.size;
            }
            return result;
          });
          outcome.skipped.sort((a, b) => a.row - b.row);
          outcome.errors.sort((a, b) => a.row - b.row);
          return outcome;
        },
      );

      admin.post<{ Body: AccountInput & { role: "Instructor" | "Student"; password: string } }>(
        "/accounts",
        {
          schema: {
            body: body({ ...userFields, role: roleField }, [
              "name",
              "email",
              "password",
              "status",
              "role",
            ]),
          },
        },
        async (request, reply) => {
          const { name, email, role, status, password } = request.body;
          const { rows } = await pool.query(
            `INSERT INTO lms.users (name, email, role, status, password_hash, instructor_approval)
           VALUES ($1, $2, $3, $4, $5, CASE WHEN $3 = 'Instructor' THEN 'Approved' END)
           ON CONFLICT (email) DO NOTHING RETURNING id`,
            [name.trim(), email.trim().toLowerCase(), role, status, await hashPassword(password)],
          );
          return rows[0]
            ? reply.code(201).send(rows[0])
            : reject(reply, 409, "That email is already registered.");
        },
      );

      admin.put<{ Params: IdParams; Body: AccountInput }>(
        "/accounts/:id",
        { schema: { params: idParams, body: body(userFields, ["name", "email", "status"]) } },
        async (request, reply) => {
          const { name, email, status, password } = request.body;
          const hash = password ? await hashPassword(password) : null;
          try {
            const found = await transaction(pool, async (db) => {
              const updated = await db.query(
                `UPDATE lms.users SET name = $1, email = $2, status = $3,
                   password_hash = coalesce($4, password_hash), updated_at = now()
               WHERE id = $5 AND (role = 'Student' OR instructor_approval = 'Approved')`,
                [name.trim(), email.trim().toLowerCase(), status, hash, request.params.id],
              );
              if (updated.rowCount && (status === "Inactive" || hash)) {
                await db.query("DELETE FROM lms.sessions WHERE user_id = $1", [request.params.id]);
              }
              return updated.rowCount;
            });
            return found
              ? reply.code(204).send()
              : reject(reply, 404, "Student or instructor account not found.");
          } catch (error) {
            if ((error as { code?: string }).code === "23505")
              return reject(reply, 409, "That email is already registered.");
            throw error;
          }
        },
      );

      admin.patch<{ Params: IdParams; Body: { decision: "Approved" | "Rejected" } }>(
        "/accounts/:id/instructor-approval",
        {
          schema: {
            params: idParams,
            body: body({ decision: { type: "string", enum: ["Approved", "Rejected"] } }, [
              "decision",
            ]),
          },
        },
        async (request, reply) => {
          const { decision } = request.body;
          const { rowCount } = await pool.query(
            `UPDATE lms.users SET instructor_approval = $1,
               status = CASE WHEN $1 = 'Approved' THEN 'Active' ELSE 'Inactive' END, updated_at = now()
             WHERE id = $2 AND role = 'Instructor' AND instructor_approval = 'Pending'`,
            [decision, request.params.id],
          );
          return rowCount
            ? reply.code(204).send()
            : reject(reply, 409, "This instructor request is no longer pending.");
        },
      );

      const courseBody = body(courseFields, [
        "course_code",
        "course_name",
        "instructor_id",
        "status",
      ]);
      admin.route<{ Params: IdParams; Body: CourseInput }>({
        method: "PUT",
        url: "/courses/:id",
        schema: { params: idParams, body: courseBody },
        handler: async (request, reply) => saveCourse(pool, request.body, reply, request.params.id),
      });
      admin.post<{ Body: CourseInput }>(
        "/courses",
        { schema: { body: courseBody } },
        async (request, reply) => saveCourse(pool, request.body, reply),
      );

      admin.post<{ Body: EnrollmentInput }>(
        "/enrollments",
        { schema: { body: body(enrollmentFields, ["student_id", "course_id"]) } },
        async (request, reply) => {
          const { student_id, course_id } = request.body;
          const result = await transaction(pool, async (db) => {
            if (!(await canEnroll(db, student_id, course_id))) return "unavailable";
            const { rows } = await db.query(
              `INSERT INTO lms.enrollments (student_id, course_id) VALUES ($1, $2)
             ON CONFLICT (student_id, course_id) DO NOTHING RETURNING id`,
              [student_id, course_id],
            );
            return rows[0] ?? null;
          });
          if (result === "unavailable")
            return reject(reply, 422, "Choose an active student and course.");
          return result
            ? reply.code(201).send(result)
            : reject(
                reply,
                409,
                "This enrollment already exists. Reactivate it if it is inactive.",
              );
        },
      );

      admin.patch<{ Params: IdParams; Body: { status: Status } }>(
        "/enrollments/:id",
        { schema: { params: idParams, body: body({ status: statusField }, ["status"]) } },
        async (request, reply) => {
          const { id } = request.params;
          const { status } = request.body;
          const result = await transaction(pool, async (db) => {
            const { rows } = await db.query<EnrollmentInput>(
              "SELECT student_id, course_id FROM lms.enrollments WHERE id = $1",
              [id],
            );
            if (!rows[0]) return "missing";
            if (
              status === "Active" &&
              !(await canEnroll(db, rows[0].student_id, rows[0].course_id))
            )
              return "unavailable";
            await db.query(
              "UPDATE lms.enrollments SET status = $1, updated_at = now() WHERE id = $2",
              [status, id],
            );
            return "saved";
          });
          if (result === "missing") return reject(reply, 404, "Enrollment not found.");
          if (result === "unavailable")
            return reject(reply, 422, "The student and course must both be active.");
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/admin" },
  );
}

async function saveCourse(
  pool: Pool,
  course: CourseInput,
  reply: Parameters<typeof reject>[0],
  id?: string,
) {
  const { course_code, course_name, description = "", instructor_id, status } = course;
  try {
    const result = await transaction(pool, async (db) => {
      const instructor = await db.query(
        "SELECT status FROM lms.users WHERE id = $1 AND role = 'Instructor' FOR SHARE",
        [instructor_id],
      );
      if (!instructor.rows[0]) return "instructor";
      const current = id
        ? await db.query("SELECT instructor_id, status FROM lms.courses WHERE id = $1 FOR UPDATE", [
            id,
          ])
        : undefined;
      if (current && !current.rowCount) return "missing";
      const previous = current?.rows[0];
      if (
        instructor.rows[0].status !== "Active" &&
        ((status === "Active" && previous?.status !== "Active") ||
          previous?.instructor_id !== instructor_id)
      ) {
        return "instructor";
      }
      const hasTerm = course.term_id !== undefined;
      if (course.term_id) {
        const term = await db.query("SELECT 1 FROM lms.terms WHERE id = $1 FOR SHARE", [
          course.term_id,
        ]);
        if (!term.rowCount) return "term";
      }
      const values = [
        course_code.trim().toUpperCase(),
        course_name.trim(),
        description.trim(),
        instructor_id,
        status,
      ];
      if (id) {
        await db.query(
          `
          UPDATE lms.courses SET course_code = $1, course_name = $2, description = $3,
            instructor_id = $4, status = $5,
            term_id = CASE WHEN $7::boolean THEN $8::uuid ELSE term_id END, updated_at = now()
          WHERE id = $6
        `,
          [...values, id, hasTerm, course.term_id ?? null],
        );
        return "saved";
      }
      const { rows } = await db.query(
        `
        INSERT INTO lms.courses (course_code, course_name, description, instructor_id, status, term_id)
        VALUES ($1, $2, $3, $4, $5,
          CASE WHEN $6::boolean THEN $7::uuid ELSE (SELECT id FROM lms.terms WHERE is_current LIMIT 1) END)
        RETURNING id
      `,
        [...values, hasTerm, course.term_id ?? null],
      );
      await ensureCategories(db, rows[0].id);
      return { id: rows[0].id };
    });
    if (result === "missing") return reject(reply, 404, "Course not found.");
    if (result === "instructor") return reject(reply, 422, "Choose an active instructor.");
    if (result === "term") return reject(reply, 422, "Choose a valid term.");
    if (result === "saved") return reply.code(204).send();
    return reply.code(201).send(result);
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      return reject(reply, 409, "That course code is already in use.");
    throw error;
  }
}
