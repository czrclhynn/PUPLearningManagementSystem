import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { currentUser, reject, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    notificationUser: User | null;
  }
}

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const object = (properties: object, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const idParams = object({ id: uuid }, ["id"]);
const listQuery = object({ unread: { type: "string", enum: ["true", "false"] } }, []);

export type NotificationKind =
  | "announcement"
  | "activity"
  | "grade"
  | "returned"
  | "discussion_reply"
  | "system";
export type NewNotification = {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  link?: string | null;
  payload?: Record<string, unknown>;
};

const linkPattern = /^\/(?!\/)[A-Za-z0-9/_?=&.-]*$/;
const maxPerUser = 500;

// Bulk-insert one notification per user. Accepts a pool or a transaction client.
export async function notifyUsers(
  db: Pool | PoolClient,
  userIds: string[],
  n: NewNotification,
): Promise<void> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  const title = n.title.trim().slice(0, 200);
  if (!title) return;
  const body = n.body ? n.body.slice(0, 1000) : null;
  const link = n.link && n.link.length <= 500 && linkPattern.test(n.link) ? n.link : null;
  await db.query(
    `INSERT INTO lms.notifications (user_id, kind, title, body, link, payload)
     SELECT u, $2, $3, $4, $5, $6::jsonb FROM unnest($1::uuid[]) AS u`,
    [ids, n.kind, title, body, link, JSON.stringify(n.payload ?? {})],
  );
  // Keep only the newest notifications per recipient.
  await db.query(
    `DELETE FROM lms.notifications WHERE id IN (
       SELECT id FROM (
         SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS position
         FROM lms.notifications WHERE user_id = ANY($1::uuid[])
       ) ranked WHERE position > $2)`,
    [ids, maxPerUser],
  );
}

export async function notifyCourseStudents(
  db: Pool | PoolClient,
  courseId: string,
  n: NewNotification,
): Promise<void> {
  const { rows } = await db.query<{ student_id: string }>(
    `SELECT e.student_id FROM lms.enrollments e
     JOIN lms.courses c ON c.id = e.course_id
     WHERE e.course_id = $1::uuid AND e.status = 'Active' AND c.status = 'Active'`,
    [courseId],
  );
  await notifyUsers(
    db,
    rows.map((row) => row.student_id),
    n,
  );
}

export function registerNotifications(app: FastifyInstance, pool: Pool) {
  app.register(
    async (notifications) => {
      notifications.decorateRequest("notificationUser", null);
      notifications.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.notificationUser = user;
      });

      notifications.get<{ Querystring: { unread?: "true" | "false" } }>(
        "/",
        { schema: { querystring: listQuery } },
        async (request) => {
          const user = request.notificationUser!;
          const list = await pool.query(
            `SELECT id, kind, title, body, link, created_at, read_at
             FROM lms.notifications
             WHERE user_id = $1::uuid AND ($2::boolean = false OR read_at IS NULL)
             ORDER BY created_at DESC, id DESC LIMIT 100`,
            [user.id, request.query.unread === "true"],
          );
          const count = await pool.query<{ unread: number }>(
            "SELECT count(*)::int AS unread FROM lms.notifications WHERE user_id = $1::uuid AND read_at IS NULL",
            [user.id],
          );
          return { notifications: list.rows, unread: count.rows[0]?.unread ?? 0 };
        },
      );

      notifications.post("/read-all", async (request, reply) => {
        await pool.query(
          "UPDATE lms.notifications SET read_at = now() WHERE user_id = $1::uuid AND read_at IS NULL",
          [request.notificationUser!.id],
        );
        return reply.code(204).send();
      });

      notifications.post<{ Params: { id: string } }>(
        "/:id/read",
        { schema: { params: idParams } },
        async (request, reply) => {
          const { rowCount } = await pool.query(
            `UPDATE lms.notifications SET read_at = COALESCE(read_at, now())
             WHERE id = $1::uuid AND user_id = $2::uuid`,
            [request.params.id, request.notificationUser!.id],
          );
          if (!rowCount) return reject(reply, 404, "This record is unavailable in your workspace.");
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/notifications" },
  );
}
