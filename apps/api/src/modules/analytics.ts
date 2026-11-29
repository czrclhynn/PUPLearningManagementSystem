import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transaction } from "../database.js";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    analyticsUser: User | null;
  }
}

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const idParams = {
  type: "object",
  properties: { id: uuid },
  required: ["id"],
  additionalProperties: false,
};

export function registerAnalytics(app: FastifyInstance, pool: Pool) {
  app.register(
    async (analytics) => {
      analytics.decorateRequest("analyticsUser", null);
      analytics.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        if (user.role === "Student")
          return reject(reply, 403, "Instructor or administrator access is required.");
        request.analyticsUser = user;
      });

      analytics.get<{ Params: { id: string } }>(
        "/courses/:id",
        { schema: { params: idParams } },
        async (request, reply) => {
          const user = request.analyticsUser!;
          const result = await transaction(pool, async (db) => {
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
            const found = await db.query<{ id: string; code: string; title: string }>(
              `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
               WHERE c.id = $1::uuid AND c.status = 'Active'
                 AND ($2::text = 'Administrator'
                   OR ($2::text = 'Instructor' AND c.instructor_id = $3::uuid))`,
              [request.params.id, user.role, user.id],
            );
            const course = found.rows[0];
            if (!course) return null;
            const enrolled = await db.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM lms.enrollments
               WHERE course_id = $1::uuid AND status = 'Active'`,
              [course.id],
            );
            const total = enrolled.rows[0]?.count ?? 0;
            const activities = await db.query(
              `WITH roster AS (
                 SELECT student_id FROM lms.enrollments
                 WHERE course_id = $1::uuid AND status = 'Active')
               SELECT a.id, a.title, a.kind, a.due_date, a.max_points,
                 s.submitted, g.graded,
                 CASE WHEN $2::int = 0 THEN NULL
                   ELSE round(s.submitted::numeric / $2::int * 100, 2)::text END AS submission_rate,
                 round(g.avg_score, 2)::text AS average_score,
                 round(g.avg_percent, 2)::text AS average_percent,
                 CASE WHEN a.due_date < now() THEN greatest($2::int - s.submitted, 0) ELSE 0 END AS missing,
                 0 AS late
               FROM lms.activities a
               CROSS JOIN LATERAL (
                 SELECT count(DISTINCT sub.student_id)::int AS submitted
                 FROM lms.submissions sub JOIN roster r ON r.student_id = sub.student_id
                 WHERE sub.activity_id = a.id) s
               CROSS JOIN LATERAL (
                 SELECT count(*)::int AS graded, avg(gr.grade) AS avg_score,
                        avg(gr.grade / a.max_points * 100) AS avg_percent
                 FROM lms.grades gr JOIN roster r ON r.student_id = gr.student_id
                 WHERE gr.activity_id = a.id) g
               WHERE a.course_id = $1::uuid AND a.status = 'Active'
               ORDER BY a.due_date, a.id`,
              [course.id, total],
            );
            return { course, enrolled: total, activities: activities.rows };
          });
          if (!result) return reject(reply, 404, "This record is unavailable in your workspace.");
          return result;
        },
      );
    },
    { prefix: "/analytics" },
  );
}
