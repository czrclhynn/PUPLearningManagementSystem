import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const id = "11111111-1111-4111-8111-111111111111";
const cookie = `pup_session=${"a".repeat(64)}`;
const write = { "x-lms-request": "1" };
const signedIn = { ...write, cookie };

const from = "2026-11-01T00:00:00+08:00";
const to = "2026-12-01T00:00:00+08:00";
const range = (f: string, t: string) =>
  `/api/calendar?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`;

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

const send = (
  role: Role | null,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  payload?: object,
  headers: Record<string, string> = signedIn,
) => build(role).app.inject({ method, url, headers, payload });

const routes: [string, string, object | undefined][] = [
  ["GET", range(from, to), undefined],
  ["POST", "/api/calendar/events", { title: "x", starts_at: from }],
  ["PATCH", `/api/calendar/events/${id}`, { title: "x" }],
  ["DELETE", `/api/calendar/events/${id}`, undefined],
  ["PUT", "/api/account/profile", { name: "New Name" }],
  ["PUT", "/api/account/password", { current_password: "a", new_password: "b".repeat(12) }],
];

describe("calendar and account routes without a session", () => {
  it.each(routes)("%s %s is 401", async (method, url, payload) => {
    const response = await send(null, method as "GET", url, payload, write);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: expect.any(String) });
  });
});

describe("calendar and account writes need the verification header", () => {
  it.each(routes.filter(([method]) => method !== "GET"))(
    "%s %s without X-LMS-Request is 403",
    async (method, url, payload) => {
      const { app, query } = build("Student");
      const response = await app.inject({
        method: method as "POST",
        url,
        headers: { cookie },
        payload,
      });
      expect(response.statusCode).toBe(403);
      expect(query).not.toHaveBeenCalled();
    },
  );
});

describe("administrators have no calendar", () => {
  it.each(routes.slice(0, 4))("%s %s is 403 for an Administrator", async (method, url, payload) => {
    const response = await send("Administrator", method as "GET", url, payload);
    expect(response.statusCode).toBe(403);
  });

  it("is 403 before body validation runs", async () => {
    const response = await send("Administrator", "POST", "/api/calendar/events", { bogus: 1 });
    expect(response.statusCode).toBe(403);
  });
});

describe("GET /calendar query validation", () => {
  it.each([
    ["a missing from", `/api/calendar?to=${encodeURIComponent(to)}`],
    ["a missing to", `/api/calendar?from=${encodeURIComponent(from)}`],
    ["no query at all", "/api/calendar"],
    ["a naive from", range("2026-11-01T00:00:00", to)],
    ["a naive to", range(from, "2026-12-01T00:00:00")],
    ["a date-only from", range("2026-11-01", to)],
    ["to equal to from", range(from, from)],
    ["to before from", range(to, from)],
    ["a span over 100 days", range("2026-01-01T00:00:00Z", "2026-04-12T00:00:00Z")],
    ["an impossible date", range("2026-13-45T00:00:00Z", to)],
    ["an extra query field", `${range(from, to)}&extra=1`],
  ])("rejects %s with 400", async (_name, url) => {
    const response = await send("Student", "GET", url, undefined, { cookie });
    expect(response.statusCode).toBe(400);
  });

  it("accepts a span of exactly 100 days past validation (reaches the database)", async () => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: range("2026-01-01T00:00:00Z", "2026-04-11T00:00:00Z"),
      headers: { cookie },
    });
    expect(connect).toHaveBeenCalled();
    expect(response.statusCode).not.toBe(400);
  });
});

describe("POST /calendar/events validation", () => {
  const valid = { title: "Study", starts_at: from };
  const post = (payload: object, role: Role = "Student") =>
    send(role, "POST", "/api/calendar/events", payload);

  it.each([
    ["a missing title", { starts_at: from }],
    ["a missing starts_at", { title: "Study" }],
    ["a blank title", { ...valid, title: "   " }],
    ["an empty title", { ...valid, title: "" }],
    ["an oversize title", { ...valid, title: "x".repeat(201) }],
    ["a naive starts_at", { ...valid, starts_at: "2026-11-05T09:00" }],
    ["a naive ends_at", { ...valid, ends_at: "2026-11-05T10:00:00" }],
    ["a bad kind", { ...valid, kind: "deadline" }],
    ["a bad course uuid", { ...valid, course_id: "not-a-uuid" }],
    ["oversize notes", { ...valid, notes: "n".repeat(2001) }],
    ["an extra field", { ...valid, owner_id: id }],
    ["ends before starts", { ...valid, ends_at: "2026-10-31T00:00:00+08:00" }],
  ])("rejects %s with 400", async (_name, payload) => {
    const response = await post(payload);
    expect(response.statusCode).toBe(400);
  });

  it("returns only a generic error for a validation failure", async () => {
    const response = await post({ starts_at: from });
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
  });
});

describe("calendar date plausibility", () => {
  const bad = [
    ["year 0000", "0000-06-01T00:00:00Z"],
    ["year 1899", "1899-12-31T23:59:59Z"],
    ["month 13", "2026-13-01T00:00:00Z"],
    ["2026-02-31", "2026-02-31T00:00:00Z"],
    ["2025-02-29", "2025-02-29T00:00:00Z"],
  ];

  it.each(bad)("GET /calendar rejects %s as from with 400", async (_name, value) => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: range(value, "2026-03-01T00:00:00Z"),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(bad)("GET /calendar rejects %s as to with 400", async (_name, value) => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: range("1900-01-01T00:00:00Z", value),
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(bad)("POST /calendar/events rejects %s as starts_at with 400", async (_name, value) => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "POST",
      url: "/api/calendar/events",
      headers: signedIn,
      payload: { title: "Study", starts_at: value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(bad)("POST /calendar/events rejects %s as ends_at with 400", async (_name, value) => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "POST",
      url: "/api/calendar/events",
      headers: signedIn,
      payload: { title: "Study", starts_at: "2026-01-01T00:00:00Z", ends_at: value },
    });
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("GET /calendar accepts the leap day 2028-02-29 past validation", async () => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: range("2028-02-29T00:00:00Z", "2028-03-05T00:00:00Z"),
      headers: { cookie },
    });
    expect(connect).toHaveBeenCalled();
    expect(response.statusCode).not.toBe(400);
  });

  it("POST /calendar/events accepts the leap day 2028-02-29 past validation", async () => {
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "POST",
      url: "/api/calendar/events",
      headers: signedIn,
      payload: { title: "Leap", starts_at: "2028-02-29T09:00:00+08:00" },
    });
    expect(connect).toHaveBeenCalled();
    expect(response.statusCode).not.toBe(400);
  });
});

describe("PATCH and DELETE /calendar/events/:id validation", () => {
  it.each([
    ["an empty body", {}],
    ["a blank title", { title: "  " }],
    ["a bad kind", { kind: "nope" }],
    ["a naive starts_at", { starts_at: "2026-11-05T09:00" }],
    ["a bad course uuid", { course_id: "x" }],
    ["an extra field", { title: "T", owner_id: id }],
  ])("PATCH rejects %s with 400", async (_name, payload) => {
    const response = await send("Student", "PATCH", `/api/calendar/events/${id}`, payload);
    expect(response.statusCode).toBe(400);
  });

  it("PATCH and DELETE reject a bad uuid with 400", async () => {
    const patch = await send("Student", "PATCH", "/api/calendar/events/not-a-uuid", {
      title: "T",
    });
    expect(patch.statusCode).toBe(400);
    const del = await send("Student", "DELETE", "/api/calendar/events/not-a-uuid");
    expect(del.statusCode).toBe(400);
  });
});

describe("account body validation", () => {
  const profile = (payload: object) => send("Student", "PUT", "/api/account/profile", payload);
  const password = (payload: object) => send("Student", "PUT", "/api/account/password", payload);

  it.each([
    ["a missing name", {}],
    ["a blank name", { name: "   " }],
    ["an oversize name", { name: "n".repeat(121) }],
    ["an extra field", { name: "New Name", role: "Administrator" }],
    ["a non-string name", { name: 5 }],
  ])("PUT /account/profile rejects %s with 400", async (_name, payload) => {
    expect((await profile(payload)).statusCode).toBe(400);
  });

  it.each([
    ["a bidi override (U+202E)", "Ann‮evil"],
    ["a zero-width space (U+200B)", "Ann​Lee"],
    ["a control character (U+0007)", "Ann\u0007Lee"],
  ])("PUT /account/profile rejects a name with %s with 400", async (_name, name) => {
    const { app, query } = build("Student");
    const response = await app.inject({
      method: "PUT",
      url: "/api/account/profile",
      headers: signedIn,
      payload: { name },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
    // Only the session lookup ran; no UPDATE was issued.
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a missing current_password", { new_password: "n".repeat(12) }],
    ["a missing new_password", { current_password: "old" }],
    ["an 11 character new_password", { current_password: "old", new_password: "n".repeat(11) }],
    ["an oversize new_password", { current_password: "old", new_password: "n".repeat(129) }],
    ["an empty current_password", { current_password: "", new_password: "n".repeat(12) }],
    [
      "an extra field",
      { current_password: "old", new_password: "n".repeat(12), email: "a@b.test" },
    ],
  ])("PUT /account/password rejects %s with 400", async (_name, payload) => {
    expect((await password(payload)).statusCode).toBe(400);
  });

  it("rejects a new password equal to the current one with 400, without a database call", async () => {
    const same = "s".repeat(12);
    const { app, connect } = build("Student");
    const response = await app.inject({
      method: "PUT",
      url: "/api/account/password",
      headers: signedIn,
      payload: { current_password: same, new_password: same },
    });
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });
});
