import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject } from "./auth.js";

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const dateField = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const idParams = {
  type: "object",
  properties: { id: uuid },
  required: ["id"],
  additionalProperties: false,
};
const termBody = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1, maxLength: 60, pattern: "\\S" },
    starts_on: dateField,
    ends_on: dateField,
  },
  required: ["name", "starts_on", "ends_on"],
  additionalProperties: false,
};
type TermInput = { name: string; starts_on: string; ends_on: string };

const columns = `to_char(t.starts_on, 'YYYY-MM-DD') AS starts_on,
  to_char(t.ends_on, 'YYYY-MM-DD') AS ends_on`;
const duplicate = "A term with that name already exists.";

function realDate(value: string) {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function validateTerm(input: TermInput) {
  if (!input.name.trim()) return "Enter a term name.";
  if (!realDate(input.starts_on) || !realDate(input.ends_on))
    return "Enter real dates in YYYY-MM-DD format.";
  if (input.ends_on <= input.starts_on) return "The term must end after it starts.";
  return null;
}

export function registerTerms(app: FastifyInstance, pool: Pool) {
  app.register(
    async (admin) => {
      admin.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        if (user.role !== "Administrator")
          return reject(reply, 403, "Administrator access is required.");
      });

      admin.get("/", async () => {
        const { rows } = await pool.query(
          `SELECT t.id, t.name, ${columns}, t.is_current,
             (SELECT count(*)::int FROM lms.courses c WHERE c.term_id = t.id) AS course_count
           FROM lms.terms t ORDER BY t.starts_on DESC, t.id`,
        );
        return rows;
      });

      admin.post<{ Body: TermInput }>(
        "/",
        { schema: { body: termBody } },
        async (request, reply) => {
          const problem = validateTerm(request.body);
          if (problem) return reject(reply, 422, problem);
          const { name, starts_on, ends_on } = request.body;
          try {
            const { rows } = await pool.query(
              `INSERT INTO lms.terms AS t (name, starts_on, ends_on)
               VALUES ($1, $2::date, $3::date)
               RETURNING t.id, t.name, ${columns}, t.is_current, 0 AS course_count`,
              [name.trim(), starts_on, ends_on],
            );
            return reply.code(201).send(rows[0]);
          } catch (error) {
            if ((error as { code?: string }).code === "23505") return reject(reply, 409, duplicate);
            throw error;
          }
        },
      );

      admin.put<{ Params: { id: string }; Body: TermInput }>(
        "/:id",
        { schema: { params: idParams, body: termBody } },
        async (request, reply) => {
          const problem = validateTerm(request.body);
          if (problem) return reject(reply, 422, problem);
          const { name, starts_on, ends_on } = request.body;
          try {
            const { rowCount } = await pool.query(
              `UPDATE lms.terms SET name = $1, starts_on = $2::date, ends_on = $3::date,
                 updated_at = now() WHERE id = $4::uuid`,
              [name.trim(), starts_on, ends_on, request.params.id],
            );
            return rowCount ? reply.code(204).send() : reject(reply, 404, "Term not found.");
          } catch (error) {
            if ((error as { code?: string }).code === "23505") return reject(reply, 409, duplicate);
            throw error;
          }
        },
      );

      admin.post<{ Params: { id: string } }>(
        "/:id/current",
        { schema: { params: idParams } },
        async (request, reply) => {
          const found = await transaction(pool, async (db) => {
            // Lock every term in id order so concurrent switches cannot deadlock or double-set.
            const locked = await db.query<{ id: string }>(
              "SELECT id FROM lms.terms ORDER BY id FOR UPDATE",
            );
            const target = request.params.id.toLowerCase();
            if (!locked.rows.some((row) => row.id.toLowerCase() === target)) return false;
            await db.query(
              "UPDATE lms.terms SET is_current = false, updated_at = now() WHERE is_current AND id <> $1::uuid",
              [target],
            );
            await db.query(
              "UPDATE lms.terms SET is_current = true, updated_at = now() WHERE id = $1::uuid AND NOT is_current",
              [target],
            );
            return true;
          });
          return found ? reply.code(204).send() : reject(reply, 404, "Term not found.");
        },
      );
    },
    { prefix: "/admin/terms" },
  );

  app.register(
    async (open) => {
      open.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
      });
      open.get("/current", async (_request, reply) => {
        const { rows } = await pool.query(
          `SELECT t.id, t.name, ${columns} FROM lms.terms t WHERE t.is_current LIMIT 1`,
        );
        // Send the JSON literal explicitly so a missing term is "null", not an empty body.
        return reply.type("application/json; charset=utf-8").send(JSON.stringify(rows[0] ?? null));
      });
    },
    { prefix: "/terms" },
  );
}
