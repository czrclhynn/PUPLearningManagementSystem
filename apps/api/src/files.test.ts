import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import {
  ALLOWED_FILE_TYPES,
  createDownloadUrl,
  createUploadUrl,
  FILE_PATH_PATTERN,
  MAX_FILE_BYTES,
  StorageError,
  storageConfigured,
} from "./storage.js";

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const id = "11111111-1111-4111-8111-111111111111";
const token = "a".repeat(64);
const cookie = `pup_session=${token}`;
const write = { "x-lms-request": "1" };
const signedIn = { ...write, cookie };
const base = `/api/learning/courses/${id}/activities/${id}`;

function build(role: "Student" | "Instructor" | "Administrator" | null) {
  const query = vi.fn(async () => ({
    rows: role ? [{ id, name: "Test User", email: "t@example.test", role }] : [],
    rowCount: role ? 1 : 0,
  }));
  const connect = vi.fn(async () => {
    throw new Error("The database must not be reached.");
  });
  const app = createApp({ query, connect } as unknown as Pool);
  apps.push(app);
  return { app, query, connect };
}

const uploadBody = { file_name: "answer.pdf", file_size: 1000, file_type: "application/pdf" };
const goodPath = `${id}/${id}/${id}/${id}-answer.pdf`;
const goodFile = { path: goodPath, name: "answer.pdf", size: 1000, type: "application/pdf" };

describe("storage constants", () => {
  it("limits files to 20 MB and an allow-list of types", () => {
    expect(MAX_FILE_BYTES).toBe(20 * 1024 * 1024);
    expect(ALLOWED_FILE_TYPES).toContain("application/pdf");
    expect(ALLOWED_FILE_TYPES).not.toContain("application/x-msdownload");
    expect(ALLOWED_FILE_TYPES).not.toContain("text/html");
  });

  describe("FILE_PATH_PATTERN", () => {
    const re = new RegExp(FILE_PATH_PATTERN);
    it("accepts course/activity/student/uuid-name", () => {
      expect(re.test(goodPath)).toBe(true);
      expect(re.test(`${id}/${id}/${id}/${id}-My_file-1.v2.docx`)).toBe(true);
    });
    it.each([
      ["a traversal segment", `${id}/${id}/../${id}-a.pdf`],
      ["a missing segment", `${id}/${id}/${id}-a.pdf`],
      ["an extra segment", `${id}/${id}/${id}/x/${id}-a.pdf`],
      ["a space in the name", `${id}/${id}/${id}/${id}-my file.pdf`],
      ["a slash in the name", `${id}/${id}/${id}/${id}-a/b.pdf`],
      ["an empty name", `${id}/${id}/${id}/${id}-`],
      ["a 121 character name", `${id}/${id}/${id}/${id}-${"a".repeat(121)}`],
      ["a non-uuid prefix", `short/${id}/${id}/${id}-a.pdf`],
      ["a leading slash", `/${goodPath}`],
      ["a trailing newline", `${goodPath}\n`],
    ])("rejects %s", (_name, path) => {
      expect(re.test(path)).toBe(false);
    });
  });

  describe("without configuration", () => {
    it("reports storage as not configured and fails with StorageError", async () => {
      vi.stubEnv("SUPABASE_URL", "");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
      expect(storageConfigured()).toBe(false);
      await expect(createUploadUrl(goodPath)).rejects.toBeInstanceOf(StorageError);
      await expect(createDownloadUrl(goodPath, "a.pdf")).rejects.toBeInstanceOf(StorageError);
    });

    it("rejects a malformed SUPABASE_URL", () => {
      vi.stubEnv("SUPABASE_URL", "not a url");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
      expect(storageConfigured()).toBe(false);
    });
  });
});

describe("upload-url role and header checks", () => {
  it("is 401 without a session", async () => {
    const response = await build(null).app.inject({
      method: "POST",
      url: `${base}/upload-url`,
      headers: write,
      payload: uploadBody,
    });
    expect(response.statusCode).toBe(401);
  });

  it.each(["Instructor", "Administrator"] as const)("is 403 for an %s", async (role) => {
    const { app, connect } = build(role);
    const response = await app.inject({
      method: "POST",
      url: `${base}/upload-url`,
      headers: signedIn,
      payload: uploadBody,
    });
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("is 403 without X-LMS-Request", async () => {
    const { app } = build("Student");
    const response = await app.inject({
      method: "POST",
      url: `${base}/upload-url`,
      headers: { cookie },
      payload: uploadBody,
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("upload-url schema", () => {
  const post = (payload: unknown, url = `${base}/upload-url`) =>
    build("Student").app.inject({
      method: "POST",
      url,
      headers: signedIn,
      payload: payload as object,
    });

  it.each([
    ["file_size 0", { ...uploadBody, file_size: 0 }],
    ["file_size negative", { ...uploadBody, file_size: -5 }],
    ["file_size over 20 MB", { ...uploadBody, file_size: 20971521 }],
    ["a fractional file_size", { ...uploadBody, file_size: 10.5 }],
    ["a string file_size", { ...uploadBody, file_size: "1000" }],
    ["a disallowed file_type", { ...uploadBody, file_type: "application/x-msdownload" }],
    ["an html file_type", { ...uploadBody, file_type: "text/html" }],
    ["an empty file_name", { ...uploadBody, file_name: "" }],
    ["a 256 character file_name", { ...uploadBody, file_name: "a".repeat(256) }],
    ["a missing file_name", { file_size: 1, file_type: "application/pdf" }],
    ["a missing file_type", { file_name: "a.pdf", file_size: 1 }],
    ["an extra top-level field", { ...uploadBody, path: goodPath }],
    ["an empty body", {}],
  ])("rejects %s with 400", async (_name, payload) => {
    expect((await post(payload)).statusCode).toBe(400);
  });

  it("rejects a bad activity uuid with 400", async () => {
    const response = await post(
      uploadBody,
      `/api/learning/courses/${id}/activities/nope/upload-url`,
    );
    expect(response.statusCode).toBe(400);
  });

  it("accepts the 20 MB boundary at the schema level", async () => {
    // Passes validation, so it reaches the handler (503 when storage is unconfigured, else other).
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const response = await post({ ...uploadBody, file_size: 20971520 });
    expect(response.statusCode).toBe(503);
  });
});

describe("submit schema", () => {
  const post = (payload: unknown, role: "Student" | "Instructor" = "Student") =>
    build(role).app.inject({
      method: "POST",
      url: `${base}/submit`,
      headers: signedIn,
      payload: payload as object,
    });

  it("rejects an empty body with 400", async () => {
    expect((await post({})).statusCode).toBe(400);
  });

  it("rejects an extra top-level field with 400", async () => {
    expect((await post({ response: "text", extra: 1 })).statusCode).toBe(400);
  });

  it.each([
    ["an extra field inside file", { ...goodFile, extra: 1 }],
    ["a missing file.path", { name: "a.pdf", size: 1, type: "application/pdf" }],
    ["a traversal path", { ...goodFile, path: `${id}/${id}/../${id}-a.pdf` }],
    ["an oversize path", { ...goodFile, path: "a".repeat(301) }],
    ["file.size 0", { ...goodFile, size: 0 }],
    ["file.size over 20 MB", { ...goodFile, size: 20971521 }],
    ["a disallowed file.type", { ...goodFile, type: "application/x-msdownload" }],
    ["an empty file.name", { ...goodFile, name: "" }],
    ["a non-object file", "file.pdf"],
  ])("rejects %s with 400", async (_name, file) => {
    expect((await post({ file })).statusCode).toBe(400);
  });

  it.each([
    ["a blank response", { response: "   " }],
    ["an empty response", { response: "" }],
    ["an oversize response", { response: "x".repeat(10001) }],
  ])("rejects %s with 400", async (_name, payload) => {
    expect((await post(payload)).statusCode).toBe(400);
  });

  it("is 401 without a session and 403 for an instructor", async () => {
    const anonymous = await build(null).app.inject({
      method: "POST",
      url: `${base}/submit`,
      headers: write,
      payload: { response: "x" },
    });
    expect(anonymous.statusCode).toBe(401);
    expect((await post({ response: "x" }, "Instructor")).statusCode).toBe(403);
  });
});

describe("submission file download route", () => {
  const url = `${base}/submissions/${id}/file`;

  it("is 401 without a session", async () => {
    const response = await build(null).app.inject({ method: "GET", url, headers: write });
    expect(response.statusCode).toBe(401);
  });

  it("is 403 for an administrator without reaching the database", async () => {
    const { app, connect } = build("Administrator");
    const response = await app.inject({ method: "GET", url, headers: { cookie } });
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("is 400 for a bad submission uuid", async () => {
    const response = await build("Student").app.inject({
      method: "GET",
      url: `${base}/submissions/nope/file`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
  });

  it("is 503 when storage is not configured", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const response = await build("Student").app.inject({ method: "GET", url, headers: { cookie } });
    expect(response.statusCode).toBe(503);
  });
});

describe("activity submission_type validation", () => {
  const activity = {
    title: "T",
    description: "D",
    due_date: "2030-01-01T00:00:00.000Z",
    max_points: 10,
  };
  it("rejects an unknown submission_type with 400", async () => {
    const response = await build("Instructor").app.inject({
      method: "POST",
      url: `/api/learning/courses/${id}/activities`,
      headers: signedIn,
      payload: { ...activity, submission_type: "video" },
    });
    expect(response.statusCode).toBe(400);
  });
});
