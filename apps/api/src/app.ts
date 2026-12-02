import Fastify from "fastify";
import type { Pool } from "pg";
import { registerAccount } from "./modules/account.js";
import { registerAdmin } from "./modules/admin.js";
import { registerAnnouncements } from "./modules/announcements.js";
import { registerAuth, reject } from "./modules/auth.js";
import { registerCalendar } from "./modules/calendar.js";
import { registerDiscussions } from "./modules/discussions.js";
import { registerHealthRoutes } from "./modules/health/routes.js";
import { registerLearning } from "./modules/learning.js";
import { registerMaterials } from "./modules/materials.js";
import { registerNotes } from "./modules/notes.js";
import { registerPlanner } from "./modules/planner.js";
import { registerAnalytics } from "./modules/analytics.js";
import { registerAttendance } from "./modules/attendance.js";
import { registerGradebook } from "./modules/gradebook.js";
import { registerNotifications } from "./modules/notifications.js";
import { registerPasswordReset } from "./modules/passwordReset.js";
import { registerQuizzes } from "./modules/quizzes.js";
import { registerSearch } from "./modules/search.js";
import { registerTerms } from "./modules/terms.js";

export function createApp(pool?: Pool, secureCookie = false, trustProxy: boolean | string = false) {
  const app = Fastify({
    logger: false,
    trustProxy,
    bodyLimit: 32768,
    // removeAdditional: false makes additionalProperties: false reject unknown fields with 400
    // instead of silently stripping them.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  app.register(registerHealthRoutes);
  if (pool) {
    app.register(
      async (api) => {
        api.addHook("onRequest", async (request, reply) => {
          reply.header("Cache-Control", "no-store");
          if (
            ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) &&
            request.headers["x-lms-request"] !== "1"
          )
            return reject(reply, 403, "Request could not be verified.");
        });
        api.get("/health/database", async (_request, reply) => {
          // Report TLS for this API's own connection. pg_stat_ssl describes the
          // server-side hop, which is unencrypted behind the Supabase pooler.
          const client = await pool.connect();
          try {
            const { rows } = await client.query(
              "SELECT to_regclass('lms.users') IS NOT NULL AS migrated",
            );
            const stream = (
              client as unknown as { connection?: { stream?: { encrypted?: boolean } } }
            ).connection?.stream;
            return rows[0]?.migrated
              ? { status: "ok", ssl: stream?.encrypted === true }
              : reject(reply, 503, "Database migration is required.");
          } finally {
            client.release();
          }
        });
        registerAuth(api, pool, secureCookie);
        registerAdmin(api, pool);
        registerLearning(api, pool);
        registerMaterials(api, pool);
        registerAnnouncements(api, pool);
        registerCalendar(api, pool);
        registerAccount(api, pool);
        registerNotes(api, pool);
        registerPlanner(api, pool);
        registerDiscussions(api, pool);
        registerGradebook(api, pool);
        registerQuizzes(api, pool);
        registerPasswordReset(api, pool);
        registerNotifications(api, pool);
        registerSearch(api, pool);
        registerAttendance(api, pool);
        registerAnalytics(api, pool);
        registerTerms(api, pool);
      },
      { prefix: "/api" },
    );
  }
  app.setErrorHandler(
    (
      error: Error & { statusCode?: number; code?: string; validation?: unknown },
      _request,
      reply,
    ) => {
      if (error.validation) return reject(reply, 400, "Check the required fields and try again.");
      if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
        return reject(reply, error.statusCode, "Invalid request.");
      }
      if (pool && (error.code || /timeout|connection/i.test(error.message))) {
        app.log.error({ code: error.code }, "LMS request failed");
        return reject(reply, 503, "The database is temporarily unavailable. Try again.");
      }
      return reject(reply, 500, "Internal Server Error");
    },
  );
  return app;
}
