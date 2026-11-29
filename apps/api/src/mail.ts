import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import nodemailer, { type Transporter } from "nodemailer";

export type Mail = { to: string; subject: string; text: string; html?: string };

let transporter: Transporter | null | undefined;
let warned = false;

let captureWarned = false;

/** Mail capture is a test aid; it is ignored in production so mail is never written to disk. */
export function captureDir() {
  const dir = process.env.MAIL_CAPTURE_DIR;
  if (!dir) return undefined;
  if (process.env.NODE_ENV === "production") {
    if (!captureWarned) {
      captureWarned = true;
      console.warn("MAIL_CAPTURE_DIR is ignored when NODE_ENV=production.");
    }
    return undefined;
  }
  return dir;
}

/** In production APP_URL must be an absolute https URL; elsewhere a bad value only warns. */
export function checkAppUrl() {
  const raw = process.env.APP_URL;
  const valid = (() => {
    try {
      return !!raw && new URL(raw).protocol === "https:";
    } catch {
      return false;
    }
  })();
  if (valid) return;
  const message =
    "APP_URL must be set to an absolute https URL (it is used in password reset links).";
  if (process.env.NODE_ENV === "production") throw new Error(message);
  console.warn(message);
}

export function appUrl() {
  if (process.env.NODE_ENV === "production") checkAppUrl();
  return (process.env.APP_URL || "http://localhost:8443").replace(/\/+$/, "");
}

function getTransporter() {
  if (transporter !== undefined) return transporter;
  const env = process.env;
  const host = env.SMTP_HOST;
  const user = env.SMTP_USER;
  const pass = env.SMTP_PASSWORD;
  const port = Number(env.SMTP_PORT);
  if (!host || !user || !pass || !Number.isInteger(port) || port <= 0 || !env.MAIL_FROM) {
    if (!warned) {
      warned = true;
      console.warn("Mail is not configured (SMTP_* and MAIL_FROM); emails are skipped.");
    }
    transporter = null;
    return transporter;
  }
  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  return transporter;
}

export async function sendMail({ to, subject, text, html }: Mail) {
  const capture = captureDir();
  const reserved = to.trim().toLowerCase().endsWith("@example.test");
  if (capture) {
    await mkdir(capture, { recursive: true });
    const name = `${Date.now()}-${randomBytes(6).toString("hex")}.json`;
    await writeFile(
      join(capture, name),
      JSON.stringify({ to, subject, text, html, sent_at: new Date().toISOString() }),
    );
    return;
  }
  // Never deliver to the reserved test domain.
  if (reserved) return;
  const mailer = getTransporter();
  if (!mailer) return;
  await mailer.sendMail({ from: process.env.MAIL_FROM, to, subject, text, html });
}
