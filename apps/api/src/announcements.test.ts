import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const id = "11111111-1111-4111-8111-111111111111";
const token = "a".repeat(64);
const cookie = `pup_session=${token}`;
const write = { "x-lms-request": "1" };
const signedIn = { ...write, cookie };

/** A pool stub: the session lookup returns `role`, or nobody when `role` is null. */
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

describe("announcement routes without a session", () => {
  it.each([
    ["GET", "/api/announcements"],
    ["GET", "/api/announcements/unread-count"],
    ["POST", "/api/announcements/read-all"],
    ["POST", `/api/announcements/${id}/read`],
    ["POST", "/api/announcements"],
    ["PATCH", `/api/announcements/${id}`],
  ])("%s %s is 401", async (method, url) => {
    const { app } = build(null);
    const response = await app.inject({
      method: method as "GET",
      url,
      headers: write,
      payload: method === "GET" ? undefined : { title: "x" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("rejects a malformed session cookie as 401", async () => {
    const { app, query } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: "/api/announcements",
      headers: { cookie: "pup_session=not-a-token" },
    });
    expect(response.statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("announcement writes need the verification header", () => {
  it.each([
    ["POST", "/api/announcements", { course_id: null, title: "T", body: "B" }],
    ["PATCH", `/api/announcements/${id}`, { pinned: true }],
    ["POST", "/api/announcements/read-all", undefined],
    ["POST", `/api/announcements/${id}/read`, undefined],
  ])("%s %s without X-LMS-Request is 403", async (method, url, payload) => {
    const { app, query } = build("Administrator");
    const response = await app.inject({
      method: method as "POST",
      url,
      headers: { cookie },
      payload,
    });
    expect(response.statusCode).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects a wrong header value", async () => {
    const { app } = build("Administrator");
    const response = await app.inject({
      method: "POST",
      url: "/api/announcements/read-all",
      headers: { cookie, "x-lms-request": "0" },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("announcement request validation", () => {
  const valid = { course_id: id, title: "Title", body: "Body" };
  const post = (role: "Instructor" | "Administrator", payload: unknown) =>
    build(role).app.inject({
      method: "POST",
      url: "/api/announcements",
      headers: signedIn,
      payload: payload as object,
    });

  it.each([
    ["a missing title", { course_id: id, body: "Body" }],
    ["a missing course_id", { title: "Title", body: "Body" }],
    ["a bad course uuid", { ...valid, course_id: "not-a-uuid" }],
    ["a blank title", { ...valid, title: "   " }],
    ["an empty body", { ...valid, body: "" }],
    ["an oversize title", { ...valid, title: "x".repeat(201) }],
    ["an oversize body", { ...valid, body: "x".repeat(10001) }],
    ["a non-boolean pinned", { ...valid, pinned: "yes" }],
  ])("POST rejects %s with 400", async (_name, payload) => {
    const response = await post("Administrator", payload);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["an empty body", {}],
    ["a bad status", { status: "Deleted" }],
    ["a blank title", { title: "" }],
    ["a non-boolean pinned", { pinned: 1 }],
  ])("PATCH rejects %s with 400", async (_name, payload) => {
    const response = await build("Administrator").app.inject({
      method: "PATCH",
      url: `/api/announcements/${id}`,
      headers: signedIn,
      payload,
    });
    expect(response.statusCode).toBe(400);
  });

  it("PATCH and read reject a bad uuid with 400", async () => {
    const { app } = build("Administrator");
    const patch = await app.inject({
      method: "PATCH",
      url: "/api/announcements/not-a-uuid",
      headers: signedIn,
      payload: { pinned: true },
    });
    expect(patch.statusCode).toBe(400);
    const read = await app.inject({
      method: "POST",
      url: "/api/announcements/not-a-uuid/read",
      headers: signedIn,
    });
    expect(read.statusCode).toBe(400);
  });

  it.each([
    ["includeInactive=maybe"],
    ["includeInactive=1"],
    ["includeInactive=TRUE"],
    ["courseId=not-a-uuid"],
    ["courseId=Global"],
  ])("GET rejects ?%s with 400", async (query) => {
    const response = await build("Administrator").app.inject({
      method: "GET",
      url: `/api/announcements?${query}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
  });

  it("does not reveal internals in a validation error", async () => {
    const response = await post("Administrator", { course_id: id, body: "Body" });
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
  });
});

describe("extra fields are rejected", () => {
  it("POST /announcements rejects an extra field with 400", async () => {
    const response = await build("Administrator").app.inject({
      method: "POST",
      url: "/api/announcements",
      headers: signedIn,
      payload: { course_id: id, title: "T", body: "B", extra: 1 },
    });
    expect(response.statusCode).toBe(400);
  });

  it("PATCH /announcements/:id rejects an extra field with 400", async () => {
    const response = await build("Administrator").app.inject({
      method: "PATCH",
      url: `/api/announcements/${id}`,
      headers: signedIn,
      payload: { title: "T", author_id: id },
    });
    expect(response.statusCode).toBe(400);
  });

  it("POST /auth/login rejects an extra field with 400", async () => {
    const response = await build(null).app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: write,
      payload: { email: "a@b.test", password: "pw", role: "Administrator" },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe("announcement role checks that never reach the database", () => {
  it("a student cannot post (403)", async () => {
    const { app } = build("Student");
    const response = await app.inject({
      method: "POST",
      url: "/api/announcements",
      headers: signedIn,
      payload: { course_id: id, title: "T", body: "B" },
    });
    expect(response.statusCode).toBe(403);
  });

  it("an instructor cannot post university-wide (403)", async () => {
    const { app, connect } = build("Instructor");
    const response = await app.inject({
      method: "POST",
      url: "/api/announcements",
      headers: signedIn,
      payload: { course_id: null, title: "T", body: "B" },
    });
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("whitespace-only content that passes the schema is still 400", async () => {
    // "\S" pattern already rejects it; confirms the layered check yields the same status.
    const response = await build("Instructor").app.inject({
      method: "POST",
      url: "/api/announcements",
      headers: signedIn,
      payload: { course_id: id, title: "\n\t ", body: "B" },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe("login body validation", () => {
  it.each([
    ["a missing password", { email: "a@b.test" }],
    ["a non-boolean remember", { email: "a@b.test", password: "pw", remember: "yes" }],
    ["an oversize password", { email: "a@b.test", password: "p".repeat(129) }],
  ])("rejects %s with 400", async (_name, payload) => {
    const { app, query } = build(null);
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: write,
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});
