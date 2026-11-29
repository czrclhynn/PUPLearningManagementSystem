import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transaction } from "../database.js";
import { hashPassword, verifyPassword } from "../password.js";
import { currentUser, reject, requestToken, type User } from "./auth.js";

declare module "fastify" {
  interface FastifyRequest {
    accountUser: User | null;
  }
}

const object = (properties: object, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const nameField = { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" };
const profileBody = object({ name: nameField }, ["name"]);
const passwordBody = object(
  {
    current_password: { type: "string", minLength: 1, maxLength: 128 },
    new_password: { type: "string", minLength: 12, maxLength: 128 },
  },
  ["current_password", "new_password"],
);

const maxFailures = 5;
const windowMs = 15 * 60000;
const maxEntries = 10000;

const badNameChars = /[\p{Cc}\p{Cf}]/u;

export function registerAccount(app: FastifyInstance, pool: Pool) {
  app.register(
    async (account) => {
      type Attempt = { count: number; reset: number };
      const failures = new Map<string, Attempt>();
      const inFlight = new Set<string>();
      const sweep = setInterval(() => {
        const now = Date.now();
        for (const [key, attempt] of failures) if (attempt.reset <= now) failures.delete(key);
      }, 60000).unref();
      account.addHook("onClose", async () => clearInterval(sweep));

      const live = (key: string) => {
        const entry = failures.get(key);
        return entry && entry.reset > Date.now() ? entry : undefined;
      };
      const recordFailure = (key: string) => {
        const entry = live(key);
        // Re-insert so Map order tracks recency; evict the least recently active key at the cap.
        failures.delete(key);
        if (entry) {
          failures.set(key, { ...entry, count: entry.count + 1 });
          return;
        }
        if (failures.size >= maxEntries) {
          const oldest = failures.keys().next();
          if (!oldest.done) failures.delete(oldest.value);
        }
        failures.set(key, { count: 1, reset: Date.now() + windowMs });
      };

      account.decorateRequest("accountUser", null);
      account.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        request.accountUser = user;
      });

      account.put<{ Body: { name: string } }>(
        "/profile",
        { schema: { body: profileBody } },
        async (request, reply) => {
          const user = request.accountUser!;
          const name = request.body.name.normalize("NFC").trim();
          // NFC can lengthen some strings, so re-check the 120-character limit after it.
          if (!name || name.length > 120 || badNameChars.test(name))
            return reject(reply, 400, "Check the required fields and try again.");
          const { rows } = await pool.query<User>(
            `UPDATE lms.users SET name = $2, updated_at = now()
             WHERE id = $1 AND status = 'Active' RETURNING id, name, email, role`,
            [user.id, name],
          );
          if (!rows[0]) return reject(reply, 404, "This record is unavailable in your workspace.");
          return rows[0];
        },
      );

      account.put<{ Body: { current_password: string; new_password: string } }>(
        "/password",
        { schema: { body: passwordBody } },
        async (request, reply) => {
          const user = request.accountUser!;
          const { current_password: current, new_password: next } = request.body;
          const limited = "Too many attempts. Try again in a few minutes.";
          // Checked before the limiter: both values come from the caller and reveal nothing.
          if (current === next)
            return reject(reply, 400, "Your new password must be different from the current one.");
          const entry = live(user.id);
          if (entry && entry.count >= maxFailures) return reject(reply, 429, limited);
          if (inFlight.has(user.id)) return reject(reply, 429, limited);
          // Count the attempt before any await so parallel requests cannot bypass the limit.
          recordFailure(user.id);
          inFlight.add(user.id);
          try {
            const found = await pool.query<{ password_hash: string }>(
              "SELECT password_hash FROM lms.users WHERE id = $1 AND status = 'Active'",
              [user.id],
            );
            const oldHash = found.rows[0]?.password_hash;
            if (!oldHash)
              return reject(reply, 404, "This record is unavailable in your workspace.");
            if (!(await verifyPassword(current, oldHash)))
              return reject(reply, 400, "Your current password is incorrect.");
            const newHash = await hashPassword(next);
            const changed = await transaction(pool, async (db) => {
              const updated = await db.query(
                `UPDATE lms.users SET password_hash = $2, updated_at = now()
                 WHERE id = $1 AND status = 'Active' AND password_hash = $3`,
                [user.id, newHash, oldHash],
              );
              if (!updated.rowCount) return false;
              await db.query(
                "DELETE FROM lms.sessions WHERE user_id = $1 AND token_hash IS DISTINCT FROM $2",
                [user.id, requestToken(request)],
              );
              return true;
            });
            if (!changed) return reject(reply, 409, "Your account changed. Please try again.");
            failures.delete(user.id);
            return reply.code(204).send();
          } finally {
            inFlight.delete(user.id);
          }
        },
      );
    },
    { prefix: "/account" },
  );
}
