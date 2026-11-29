import { createHash, randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transaction } from "../database.js";
import { appUrl, captureDir, sendMail } from "../mail.js";
import { hashPassword } from "../password.js";
import { reject } from "./auth.js";

const object = (properties: object, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const requestBody = object({ email: { type: "string", minLength: 1, maxLength: 254 } }, ["email"]);
const confirmBody = object(
  {
    token: { type: "string", pattern: "^[a-f0-9]{64}$" },
    new_password: { type: "string", minLength: 12, maxLength: 128 },
  },
  ["token", "new_password"],
);

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const maxEntries = 10000;
const tokenMinutes = 30;
const accepted = { message: "If that account exists, a reset link has been sent." };
const tooMany = "Too many attempts. Try again later.";
const invalidLink = "This reset link is invalid or has expired.";

export function registerPasswordReset(app: FastifyInstance, pool: Pool) {
  app.register(
    async (reset) => {
      type Attempt = { count: number; reset: number };
      const ipRequests = new Map<string, Attempt>();
      const emailRequests = new Map<string, Attempt>();
      const ipConfirms = new Map<string, Attempt>();
      const stores = [ipRequests, emailRequests, ipConfirms];
      const sweep = setInterval(() => {
        const now = Date.now();
        for (const store of stores)
          for (const [key, attempt] of store) if (attempt.reset <= now) store.delete(key);
      }, 60000).unref();
      reset.addHook("onClose", async () => clearInterval(sweep));

      // Counts the attempt and returns false when the limit is already reached.
      const allow = (store: Map<string, Attempt>, key: string, limit: number, windowMs: number) => {
        const found = store.get(key);
        const entry = found && found.reset > Date.now() ? found : undefined;
        if (entry && entry.count >= limit) return false;
        store.delete(key);
        if (entry) store.set(key, { ...entry, count: entry.count + 1 });
        else {
          if (store.size >= maxEntries) {
            const oldest = store.keys().next();
            if (!oldest.done) store.delete(oldest.value);
          }
          store.set(key, { count: 1, reset: Date.now() + windowMs });
        }
        return true;
      };

      reset.post<{ Body: { email: string } }>(
        "/request",
        { schema: { body: requestBody } },
        async (request, reply) => {
          const started = Date.now();
          const email = request.body.email.trim().toLowerCase();
          const ipOk = allow(ipRequests, request.ip, 5, 15 * 60000);
          const emailOk = allow(emailRequests, sha256(email), 3, 60 * 60000);
          if (!ipOk || !emailOk) return reject(reply, 429, tooMany);

          const token = randomBytes(32).toString("hex");
          const issued = await transaction(pool, async (db) => {
            const found = await db.query<{ id: string; name: string }>(
              "SELECT id, name FROM lms.users WHERE email = $1 AND status = 'Active' FOR UPDATE",
              [email],
            );
            const user = found.rows[0];
            if (!user) return null;
            await db.query(
              "UPDATE lms.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
              [user.id],
            );
            await db.query(
              `INSERT INTO lms.password_resets (token_hash, user_id, expires_at, requested_ip)
               VALUES ($1, $2, now() + $3 * interval '1 minute', $4)`,
              [sha256(token), user.id, tokenMinutes, request.ip.slice(0, 64)],
            );
            return user;
          });

          if (issued) {
            const link = `${appUrl()}/reset-password?token=${token}`;
            const send = sendMail({
              to: email,
              subject: "Reset your PUP LMS password",
              text:
                `Hello ${issued.name},\n\nUse this link to reset your password. ` +
                `It expires in ${tokenMinutes} minutes and works once:\n${link}\n\n` +
                "If you did not request this, you can ignore this email.",
              html:
                `<p>Hello ${escapeHtml(issued.name)},</p>` +
                `<p>Use this link to reset your password. It expires in ${tokenMinutes} minutes and works once:</p>` +
                `<p><a href="${link}">Reset your password</a></p>` +
                "<p>If you did not request this, you can ignore this email.</p>",
            }).catch((error: unknown) => {
              request.log.error(
                { err: error instanceof Error ? error.message : "unknown" },
                "password reset email failed",
              );
            });
            // Detach in production so response timing does not reveal whether the account exists.
            if (captureDir()) await send;
          }
          // Equalise timing: both paths wait out the same randomised floor before answering.
          const floor = 150 + randomInt(151);
          const remaining = floor - (Date.now() - started);
          if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
          return reply.code(202).send(accepted);
        },
      );

      reset.post<{ Body: { token: string; new_password: string } }>(
        "/confirm",
        { schema: { body: confirmBody } },
        async (request, reply) => {
          if (!allow(ipConfirms, request.ip, 10, 15 * 60000)) return reject(reply, 429, tooMany);
          const { token, new_password: password } = request.body;
          const done = await transaction(pool, async (db) => {
            const found = await db.query<{ user_id: string }>(
              `SELECT pr.user_id FROM lms.password_resets pr
               JOIN lms.users u ON u.id = pr.user_id
               WHERE pr.token_hash = $1 AND pr.used_at IS NULL AND pr.expires_at > now()
                 AND u.status = 'Active'
               FOR UPDATE OF pr, u`,
              [sha256(token)],
            );
            const userId = found.rows[0]?.user_id;
            if (!userId) return false;
            const hash = await hashPassword(password);
            await db.query(
              "UPDATE lms.users SET password_hash = $2, updated_at = now() WHERE id = $1",
              [userId, hash],
            );
            await db.query(
              "UPDATE lms.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
              [userId],
            );
            await db.query("DELETE FROM lms.sessions WHERE user_id = $1", [userId]);
            return true;
          });
          if (!done) return reject(reply, 400, invalidLink);
          return reply.code(204).send();
        },
      );
    },
    { prefix: "/auth/password-reset" },
  );
}
