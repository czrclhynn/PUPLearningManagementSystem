import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const id = "11111111-1111-4111-8111-111111111111";
const id2 = "22222222-2222-4222-8222-222222222222";
const token = "a".repeat(64);
const cookie = `pup_session=${token}`;
const write = { "x-lms-request": "1" };
const signedIn = { ...write, cookie };
type Role = "Student" | "Instructor" | "Administrator";

/** A pool stub: the session lookup returns `role`, or nobody when `role` is null. */
function build(role: Role | null) {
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

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const routes: [Method, string, object | undefined][] = [
  ["GET", "/api/notes", undefined],
  ["POST", "/api/notes", { title: "T" }],
  ["PATCH", `/api/notes/${id}`, { title: "T" }],
  ["DELETE", `/api/notes/${id}`, undefined],
  ["GET", "/api/planner", undefined],
  ["POST", "/api/planner", { title: "T" }],
  ["PUT", "/api/planner/order", { ids: [id] }],
  ["PATCH", `/api/planner/${id}`, { done: true }],
  ["DELETE", `/api/planner/${id}`, undefined],
  ["GET", "/api/discussions", undefined],
  ["GET", `/api/discussions/${id}`, undefined],
  ["POST", "/api/discussions", { course_id: id, title: "T", body: "B" }],
  ["POST", `/api/discussions/${id}/replies`, { body: "B" }],
  ["PATCH", `/api/discussions/${id}`, { pinned: true }],
  ["PATCH", `/api/discussions/${id}/replies/${id2}`, { status: "Inactive" }],
];

describe("collaboration routes without a session", () => {
  it.each(routes)("%s %s is 401", async (method, url, payload) => {
    const { app } = build(null);
    const response = await app.inject({ method, url, headers: write, payload });
    expect(response.statusCode).toBe(401);
  });

  it("rejects a malformed session cookie as 401", async () => {
    const { app, query } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: "/api/planner",
      headers: { cookie: "pup_session=not-a-token" },
    });
    expect(response.statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("collaboration writes need the verification header", () => {
  it.each(routes.filter(([method]) => method !== "GET"))(
    "%s %s without X-LMS-Request is 403",
    async (method, url, payload) => {
      const { app, query } = build("Student");
      const response = await app.inject({ method, url, headers: { cookie }, payload });
      expect(response.statusCode).toBe(403);
      expect(query).not.toHaveBeenCalled();
    },
  );
});

async function send(role: Role, method: Method, url: string, payload?: unknown) {
  const { app, connect } = build(role);
  const response = await app.inject({
    method,
    url,
    headers: signedIn,
    payload: payload as object | undefined,
  });
  // Every case here must be rejected before the handler opens a transaction.
  expect(connect).not.toHaveBeenCalled();
  return response;
}

describe("notes validation", () => {
  const valid = { title: "Title", body: "Body", course_id: id, bookmarked: false };

  it.each([
    ["a missing title", { body: "Body" }],
    ["an empty title", { title: "" }],
    ["a blank title", { title: "   " }],
    ["an oversize title", { title: "x".repeat(201) }],
    ["a bad course uuid", { ...valid, course_id: "not-a-uuid" }],
    ["a non-boolean bookmarked", { ...valid, bookmarked: "yes" }],
    ["an extra field", { ...valid, owner_id: id }],
  ])("POST rejects %s with 400", async (_name, payload) => {
    expect((await send("Student", "POST", "/api/notes", payload)).statusCode).toBe(400);
  });

  it.each([
    ["an empty PATCH", {}],
    ["a blank title", { title: "  " }],
    ["a bad course uuid", { course_id: "nope" }],
    ["an extra field", { title: "T", owner_id: id }],
  ])("PATCH rejects %s with 400", async (_name, payload) => {
    expect((await send("Student", "PATCH", `/api/notes/${id}`, payload)).statusCode).toBe(400);
  });

  it("PATCH and DELETE reject a bad uuid with 400", async () => {
    const patch = await send("Student", "PATCH", "/api/notes/not-a-uuid", { title: "T" });
    expect(patch.statusCode).toBe(400);
    const del = await send("Student", "DELETE", "/api/notes/not-a-uuid");
    expect(del.statusCode).toBe(400);
  });

  it.each([
    ["q over 100 characters", `q=${"x".repeat(101)}`],
    ["a bad courseId", "courseId=not-a-uuid"],
    ["bookmarked=false", "bookmarked=false"],
    ["bookmarked=1", "bookmarked=1"],
  ])("GET rejects %s with 400", async (_name, query) => {
    expect((await send("Student", "GET", `/api/notes?${query}`)).statusCode).toBe(400);
  });

  // Note routes raise the body limit, so the 50,000-character schema limit applies.
  it("rejects a 50,001-character body with 400", async () => {
    const post = await send("Student", "POST", "/api/notes", {
      title: "T",
      body: "x".repeat(50001),
    });
    expect(post.statusCode).toBe(400);
    const patch = await send("Student", "PATCH", `/api/notes/${id}`, {
      body: "x".repeat(50001),
    });
    expect(patch.statusCode).toBe(400);
  });

  it("returns a generic error body for a validation failure", async () => {
    const response = await send("Student", "POST", "/api/notes", { body: "no title" });
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
  });
});

describe("planner validation", () => {
  it.each([
    ["a missing title", { due_date: "2026-05-01" }],
    ["a blank title", { title: "   " }],
    ["an oversize title", { title: "x".repeat(201) }],
    ["a bad course uuid", { title: "T", course_id: "nope" }],
    ["a non-calendar date (2026-02-30)", { title: "T", due_date: "2026-02-30" }],
    ["a date before 1900 (1899-01-01)", { title: "T", due_date: "1899-01-01" }],
    ["an unpadded date (2026-1-1)", { title: "T", due_date: "2026-1-1" }],
    ["a month of 13", { title: "T", due_date: "2026-13-01" }],
    ["a day of 00", { title: "T", due_date: "2026-05-00" }],
    ["a timestamp instead of a date", { title: "T", due_date: "2026-05-01T00:00:00Z" }],
    ["an extra field", { title: "T", done: true }],
    ["an extra owner_id", { title: "T", owner_id: id }],
  ])("POST rejects %s with 400", async (_name, payload) => {
    expect((await send("Student", "POST", "/api/planner", payload)).statusCode).toBe(400);
  });

  it.each([
    ["an empty PATCH", {}],
    ["a blank title", { title: " " }],
    ["a non-boolean done", { done: "yes" }],
    ["a bad date (2026-02-30)", { due_date: "2026-02-30" }],
    ["a date before 1900", { due_date: "1899-01-01" }],
    ["an unpadded date", { due_date: "2026-1-1" }],
    ["a bad course uuid", { course_id: "nope" }],
    ["an extra field", { done: true, position: 0 }],
  ])("PATCH rejects %s with 400", async (_name, payload) => {
    expect((await send("Student", "PATCH", `/api/planner/${id}`, payload)).statusCode).toBe(400);
  });

  it("PATCH and DELETE reject a bad uuid with 400", async () => {
    const patch = await send("Student", "PATCH", "/api/planner/not-a-uuid", { done: true });
    expect(patch.statusCode).toBe(400);
    const del = await send("Student", "DELETE", "/api/planner/not-a-uuid");
    expect(del.statusCode).toBe(400);
  });

  it("rejects 1001 ids with 400 (maxItems 1000)", async () => {
    const ids = Array.from(
      { length: 1001 },
      (_v, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    expect((await send("Student", "PUT", "/api/planner/order", { ids })).statusCode).toBe(400);
  });

  it.each([
    ["an empty ids array", { ids: [] }],
    ["duplicate ids", { ids: [id, id] }],
    [
      "duplicate ids differing only by case",
      { ids: ["AAAAAAAA-1111-4111-8111-111111111111", "aaaaaaaa-1111-4111-8111-111111111111"] },
    ],
    ["a bad uuid", { ids: [id, "not-a-uuid"] }],
    ["a missing ids field", {}],
    ["ids that is not an array", { ids: id }],
    ["an extra field", { ids: [id], extra: 1 }],
  ])("PUT /planner/order rejects %s with 400", async (_name, payload) => {
    expect((await send("Student", "PUT", "/api/planner/order", payload)).statusCode).toBe(400);
  });
});

describe("discussion validation", () => {
  const valid = { course_id: id, title: "Title", body: "Body" };

  it.each([
    ["a missing title", { course_id: id, body: "Body" }],
    ["a missing course_id", { title: "Title", body: "Body" }],
    ["a bad course uuid", { ...valid, course_id: "nope" }],
    ["a blank title", { ...valid, title: "   " }],
    ["a blank body", { ...valid, body: "\n\t " }],
    ["an oversize title", { ...valid, title: "x".repeat(201) }],
    ["an oversize body", { ...valid, body: "x".repeat(10001) }],
    ["an extra field", { ...valid, pinned: true }],
  ])("POST thread rejects %s with 400", async (_name, payload) => {
    expect((await send("Student", "POST", "/api/discussions", payload)).statusCode).toBe(400);
  });

  it.each([
    ["a blank body", { body: " " }],
    ["a missing body", {}],
    ["an oversize body", { body: "x".repeat(5001) }],
    ["an extra field", { body: "B", author_id: id }],
  ])("POST reply rejects %s with 400", async (_name, payload) => {
    const response = await send("Student", "POST", `/api/discussions/${id}/replies`, payload);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["an empty PATCH", {}],
    ["a blank title", { title: "" }],
    ["an oversize body", { body: "x".repeat(10001) }],
    ["a non-boolean pinned", { pinned: 1 }],
    ["a non-boolean locked", { locked: "true" }],
    ["a bad status", { status: "Deleted" }],
    ["an extra field", { pinned: true, author_id: id }],
  ])("PATCH thread rejects %s with 400", async (_name, payload) => {
    const response = await send("Instructor", "PATCH", `/api/discussions/${id}`, payload);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["an empty PATCH", {}],
    ["a blank body", { body: "  " }],
    ["a bad status", { status: "Hidden" }],
    ["an extra field", { status: "Inactive", pinned: true }],
  ])("PATCH reply rejects %s with 400", async (_name, payload) => {
    const response = await send(
      "Instructor",
      "PATCH",
      `/api/discussions/${id}/replies/${id2}`,
      payload,
    );
    expect(response.statusCode).toBe(400);
  });

  it("rejects bad uuids in the path with 400", async () => {
    expect((await send("Student", "GET", "/api/discussions/not-a-uuid")).statusCode).toBe(400);
    const reply = await send("Student", "POST", "/api/discussions/not-a-uuid/replies", {
      body: "B",
    });
    expect(reply.statusCode).toBe(400);
    const patch = await send("Instructor", "PATCH", "/api/discussions/not-a-uuid", {
      pinned: true,
    });
    expect(patch.statusCode).toBe(400);
    const badReply = await send(
      "Instructor",
      "PATCH",
      `/api/discussions/${id}/replies/not-a-uuid`,
      { status: "Inactive" },
    );
    expect(badReply.statusCode).toBe(400);
  });

  it.each([
    ["a bad courseId", "courseId=not-a-uuid"],
    ["courseId=all", "courseId=all"],
    ["includeInactive=1", "includeInactive=1"],
    ["includeInactive=maybe", "includeInactive=maybe"],
  ])("GET rejects %s with 400", async (_name, query) => {
    expect((await send("Instructor", "GET", `/api/discussions?${query}`)).statusCode).toBe(400);
  });
});

describe("administrators are read-only in discussions", () => {
  it.each([
    ["POST", "/api/discussions", { course_id: id, title: "T", body: "B" }],
    ["POST", `/api/discussions/${id}/replies`, { body: "B" }],
    ["PATCH", `/api/discussions/${id}`, { pinned: true }],
    ["PATCH", `/api/discussions/${id}/replies/${id2}`, { status: "Inactive" }],
  ] as [Method, string, object][])(
    "%s %s is 403 without touching the database",
    async (method, url, payload) => {
      const response = await send("Administrator", method, url, payload);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        error: "Administrators have read-only access to discussions.",
      });
    },
  );

  it("an administrator still gets 400 for an invalid body before the role check matters", async () => {
    const response = await send("Administrator", "POST", "/api/discussions", { title: "T" });
    expect(response.statusCode).toBe(400);
  });
});
