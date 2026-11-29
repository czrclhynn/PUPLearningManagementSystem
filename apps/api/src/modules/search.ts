import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    searchUser: User | null;
  }
}

const searchQuery = {
  type: "object",
  properties: { q: { type: "string", minLength: 1, maxLength: 400 } },
  required: ["q"],
  additionalProperties: false,
};

// $1 caller id, $2 caller role, $3 escaped ILIKE pattern.
const visibleCourse = `(
  $2::text = 'Administrator'
  OR ($2::text = 'Instructor' AND c.instructor_id = $1::uuid)
  OR ($2::text = 'Student' AND c.status = 'Active' AND EXISTS (
    SELECT 1 FROM lms.enrollments e
    WHERE e.course_id = c.id AND e.student_id = $1::uuid AND e.status = 'Active')))`;

export function registerSearch(app: FastifyInstance, pool: Pool) {
  app.register(
    async (search) => {
      search.decorateRequest("searchUser", null);
      search.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.searchUser = user;
      });

      search.get<{ Querystring: { q: string } }>(
        "/",
        { schema: { querystring: searchQuery } },
        async (request, reply) => {
          const user = request.searchUser!;
          const q = request.query.q.trim();
          if (q.length < 2 || q.length > 100)
            return reject(reply, 400, "Search text must be 2 to 100 characters.");
          const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
          const params = [user.id, user.role, pattern];
          const [courses, activities, materials, announcements] = await Promise.all([
            pool.query(
              `SELECT c.id, c.course_code AS code, c.course_name AS title FROM lms.courses c
               WHERE ${visibleCourse}
                 AND (c.course_code ILIKE $3 ESCAPE '\\' OR c.course_name ILIKE $3 ESCAPE '\\')
               ORDER BY c.course_code, c.id LIMIT 10`,
              params,
            ),
            pool.query(
              `SELECT a.id, a.course_id, c.course_code, a.title, a.due_date
               FROM lms.activities a JOIN lms.courses c ON c.id = a.course_id
               WHERE a.status = 'Active' AND ${visibleCourse}
                 AND a.title ILIKE $3 ESCAPE '\\'
               ORDER BY a.due_date DESC, a.id LIMIT 10`,
              params,
            ),
            pool.query(
              `SELECT a.id AS activity_id, a.course_id, c.course_code, a.title, a.material_url
               FROM lms.activities a JOIN lms.courses c ON c.id = a.course_id
               WHERE a.status = 'Active' AND a.material_url IS NOT NULL AND ${visibleCourse}
                 AND (a.title ILIKE $3 ESCAPE '\\' OR a.material_url ILIKE $3 ESCAPE '\\')
               ORDER BY a.due_date DESC, a.id LIMIT 10`,
              params,
            ),
            pool.query(
              `SELECT a.id, a.course_id, c.course_code, a.title, a.created_at
               FROM lms.announcements a LEFT JOIN lms.courses c ON c.id = a.course_id
               WHERE a.status = 'Active' AND (a.course_id IS NULL OR ${visibleCourse})
                 AND a.title ILIKE $3 ESCAPE '\\'
               ORDER BY a.created_at DESC, a.id LIMIT 10`,
              params,
            ),
          ]);
          return {
            courses: courses.rows,
            activities: activities.rows,
            materials: materials.rows,
            announcements: announcements.rows,
          };
        },
      );
    },
    { prefix: "/search" },
  );
}
