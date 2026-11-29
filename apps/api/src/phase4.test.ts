import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { notifyUsers } from "./modules/notifications.js";

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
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

type Method = "GET" | "POST" | "PUT" | "PATCH";
const call = (
  app: ReturnType<typeof createApp>,
  method: Method,
  url: string,
  payload?: object,
  headers: Record<string, string> = signedIn,
) => app.inject({ method, url, headers, payload });

describe("phase 4 routes without a session are 401", () => {
  it.each<[Method, string]>([
    ["GET", "/api/notifications"],
    ["POST", "/api/notifications/read-all"],
    ["POST", `/api/notifications/${id}/read`],
    ["GET", "/api/search?q=cs"],
    ["GET", `/api/attendance/courses/${id}?date=2026-03-02`],
    ["PUT", `/api/attendance/courses/${id}`],
    ["GET", `/api/attendance/courses/${id}/summary`],
    ["GET", "/api/attendance/mine"],
    ["GET", `/api/analytics/courses/${id}`],
    ["GET", "/api/terms/current"],
    ["GET", "/api/admin/terms"],
    ["POST", "/api/admin/terms"],
    ["PUT", `/api/admin/terms/${id}`],
    ["POST", `/api/admin/terms/${id}/current`],
    ["GET", "/api/admin/accounts"],
    ["GET", "/api/admin/courses"],
    ["GET", "/api/admin/enrollments"],
    ["POST", "/api/admin/import/students"],
    ["POST", "/api/admin/import/enrollments"],
  ])("%s %s", async (method, url) => {
    const { app, connect } = build(null);
    const response = await call(app, method, url, method === "GET" ? undefined : { x: 1 }, write);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toHaveProperty("error");
    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects a malformed session cookie without touching the database", async () => {
    const { app, query } = build("Student");
    const response = await app.inject({
      method: "GET",
      url: "/api/notifications",
      headers: { cookie: "pup_session=nope" },
    });
    expect(response.statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("phase 4 writes need the verification header", () => {
  it.each<[Method, string, object?]>([
    ["POST", "/api/notifications/read-all"],
    ["POST", `/api/notifications/${id}/read`],
    ["PUT", `/api/attendance/courses/${id}`, { session_date: "2026-03-02", records: [] }],
    ["POST", "/api/admin/terms", { name: "T", starts_on: "2026-01-01", ends_on: "2026-06-01" }],
    ["POST", "/api/admin/import/students", { csv: "name,email,password" }],
    ["POST", "/api/auth/password-reset/request", { email: "a@b.test" }],
    ["POST", "/api/auth/password-reset/confirm", { token, new_password: "x".repeat(12) }],
  ])("%s %s without X-LMS-Request is 403", async (method, url, payload) => {
    const { app, query } = build("Administrator");
    const response = await call(app, method, url, payload, { cookie });
    expect(response.statusCode).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("password reset", () => {
  const request = (payload: object | undefined) =>
    call(build(null).app, "POST", "/api/auth/password-reset/request", payload, write);
  const confirm = (payload: object | undefined) =>
    call(build(null).app, "POST", "/api/auth/password-reset/confirm", payload, write);
  const goodPassword = "a-long-password-12";

  it.each([
    ["a missing email", {}],
    ["an empty email", { email: "" }],
    ["an oversize email", { email: `${"a".repeat(250)}@b.test` }],
    ["a non-string email", { email: 5 }],
    ["an extra field", { email: "a@b.test", role: "Administrator" }],
  ])("request rejects %s with 400, not 401", async (_name, payload) => {
    const response = await request(payload);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
  });

  it("request with no body is 400", async () => {
    const response = await request(undefined);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["a missing token", { new_password: goodPassword }],
    ["a missing password", { token }],
    ["a short token", { token: "a".repeat(63), new_password: goodPassword }],
    ["a long token", { token: "a".repeat(65), new_password: goodPassword }],
    ["an uppercase token", { token: "A".repeat(64), new_password: goodPassword }],
    ["a non-hex token", { token: "g".repeat(64), new_password: goodPassword }],
    ["a token with a newline", { token: `${"a".repeat(64)}\n`, new_password: goodPassword }],
    ["a password shorter than 12", { token, new_password: "a".repeat(11) }],
    ["a password longer than 128", { token, new_password: "a".repeat(129) }],
    ["an extra field", { token, new_password: goodPassword, user_id: id }],
  ])("confirm rejects %s with 400", async (_name, payload) => {
    const response = await confirm(payload);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Check the required fields and try again." });
  });

  it("password length bounds 12 and 128 pass the schema (reach the database layer)", async () => {
    for (const length of [12, 128]) {
      const { app, connect } = build(null);
      const response = await call(
        app,
        "POST",
        "/api/auth/password-reset/confirm",
        { token, new_password: "p".repeat(length) },
        write,
      );
      expect(response.statusCode, `length ${length}`).not.toBe(400);
      expect(response.statusCode).not.toBe(401);
      expect(connect).toHaveBeenCalled();
    }
  });

  it("is reachable without a session: a valid request is not 401", async () => {
    const { app, connect } = build(null);
    const response = await call(
      app,
      "POST",
      "/api/auth/password-reset/request",
      { email: "someone@example.test" },
      write,
    );
    expect(response.statusCode).not.toBe(401);
    expect(response.statusCode).not.toBe(403);
    expect(connect).toHaveBeenCalled();
  });

  it("limits requests per address after five attempts (429)", async () => {
    const { app } = build(null);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const response = await call(
        app,
        "POST",
        "/api/auth/password-reset/request",
        { email: `person${i}@example.test` },
        write,
      );
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);
  });

  it("limits requests for one email after three attempts (429)", async () => {
    const { app } = build(null);
    const statuses: number[] = [];
    for (const email of [
      "Same@Example.test",
      "same@example.test",
      " same@example.test ",
      "same@example.test",
    ]) {
      const response = await call(
        app,
        "POST",
        "/api/auth/password-reset/request",
        { email },
        write,
      );
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 3)).not.toContain(429);
    expect(statuses[3]).toBe(429);
  });

  it("limits confirm attempts per address after ten (429)", async () => {
    const { app } = build(null);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      const response = await call(
        app,
        "POST",
        "/api/auth/password-reset/confirm",
        { token: i.toString(16).padStart(64, "0"), new_password: "a-long-password-12" },
        write,
      );
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 10)).not.toContain(429);
    expect(statuses[10]).toBe(429);
  });
});

describe("notifications", () => {
  it.each([["unread=maybe"], ["unread=1"], ["unread=TRUE"], ["limit=5"]])(
    "GET rejects ?%s with 400",
    async (query) => {
      const response = await call(build("Student").app, "GET", `/api/notifications?${query}`);
      expect(response.statusCode).toBe(400);
    },
  );

  it("POST /:id/read rejects a bad uuid with 400", async () => {
    const response = await call(build("Student").app, "POST", "/api/notifications/not-a-uuid/read");
    expect(response.statusCode).toBe(400);
  });
});

describe("notification links stay inside the app", () => {
  async function insertedLink(link: string | null | undefined) {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    await notifyUsers({ query } as unknown as Pool, [id], { kind: "system", title: "T", link });
    const first = query.mock.calls[0] as unknown as [string, unknown[]];
    return first[1][4];
  }

  it.each([
    ["/announcements"],
    ["/course?tab=activities&id=abc"],
    ["/discussions?id=11111111-1111-4111-8111-111111111111"],
  ])("keeps %s", async (link) => {
    expect(await insertedLink(link)).toBe(link);
  });

  it.each([
    ["a protocol-relative url", "//evil.example"],
    ["a protocol-relative url with a path", "//evil.example/path"],
    ["three slashes", "///evil.example"],
    ["an absolute https url", "https://evil.example"],
    ["a javascript url", "javascript:alert(1)"],
    ["a backslash prefix", "/\\evil.example"],
    ["a relative path", "announcements"],
    ["a path with a space", "/a b"],
    ["a path with markup", "/a<script>"],
    ["an over-long link", `/${"a".repeat(500)}`],
    ["an empty link", ""],
  ])("stores null for %s", async (_name, link) => {
    expect(await insertedLink(link)).toBeNull();
  });

  it("stores null when no link is given", async () => {
    expect(await insertedLink(undefined)).toBeNull();
    expect(await insertedLink(null)).toBeNull();
  });

  it("does nothing for no recipients or a blank title", async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const db = { query } as unknown as Pool;
    await notifyUsers(db, [], { kind: "system", title: "T" });
    await notifyUsers(db, [id], { kind: "system", title: "   " });
    expect(query).not.toHaveBeenCalled();
  });

  it("de-duplicates recipients and trims and caps the title", async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    await notifyUsers({ query } as unknown as Pool, [id, id, other], {
      kind: "announcement",
      title: `  ${"t".repeat(300)}  `,
    });
    const [, params] = query.mock.calls[0] as unknown as [string, [string[], string, string]];
    expect(params[0]).toEqual([id, other]);
    expect(params[2]).toHaveLength(200);
  });
});

describe("search", () => {
  const search = (role: Role, q: string | undefined) =>
    call(
      build(role).app,
      "GET",
      q === undefined ? "/api/search" : `/api/search?q=${encodeURIComponent(q)}`,
    );

  it.each([
    ["is missing", undefined],
    ["is empty", ""],
    ["is 1 character", "a"],
    ["is 1 character plus spaces", "  a  "],
    ["is only spaces", "     "],
    ["is 101 characters", "a".repeat(101)],
    ["is 101 characters once trimmed of padding", ` ${"a".repeat(101)} `],
    ["is over the schema limit", "a".repeat(401)],
  ])("rejects q that %s with 400", async (_name, q) => {
    const response = await search("Student", q);
    expect(response.statusCode).toBe(400);
  });

  it("rejects an unknown query parameter with 400", async () => {
    const response = await call(build("Student").app, "GET", "/api/search?q=ab&extra=1");
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["2 characters", "ab"],
    ["100 characters", "a".repeat(100)],
    ["100 characters with padding", `   ${"a".repeat(100)}   `],
    ["wildcards", "%_\\"],
  ])("accepts q of %s", async (_name, q) => {
    const response = await search("Student", q);
    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json()).sort()).toEqual([
      "activities",
      "announcements",
      "courses",
      "materials",
    ]);
  });

  it("escapes LIKE wildcards in the pattern it sends to the database", async () => {
    const { app, query } = build("Student");
    await call(app, "GET", `/api/search?q=${encodeURIComponent("50%_x\\")}`);
    const patterns = query.mock.calls
      .map((args) => (args as unknown as [string, unknown[]?])[1])
      .filter((params): params is unknown[] => Array.isArray(params) && params.length === 3)
      .map((params) => params[2]);
    expect(patterns.length).toBe(4);
    for (const pattern of patterns) expect(pattern).toBe("%50\\%\\_x\\\\%");
  });

  it("scopes every query to the caller's id and role", async () => {
    const { app, query } = build("Student");
    await call(app, "GET", "/api/search?q=ab");
    const scoped = query.mock.calls
      .map((args) => (args as unknown as [string, unknown[]?])[1])
      .filter((params): params is unknown[] => Array.isArray(params) && params.length === 3);
    expect(scoped.length).toBe(4);
    for (const params of scoped) expect(params.slice(0, 2)).toEqual([id, "Student"]);
  });
});

describe("attendance role checks never reach the database", () => {
  const validSave = {
    session_date: "2026-03-02",
    records: [{ student_id: other, status: "Present" }],
  };
  const course = `/api/attendance/courses/${id}`;

  it.each<[Method, string, object?]>([
    ["GET", `${course}?date=2026-03-02`],
    ["GET", `${course}/summary`],
    ["PUT", course, validSave],
  ])("a student on %s %s is 403", async (method, url, payload) => {
    const { app, connect } = build("Student");
    const response = await call(app, method, url, payload);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("a student is 403 on a course route even with a bad date or body", async () => {
    // After the role check moved to onRequest, validation cannot leak information to students.
    const { app } = build("Student");
    const get = await call(app, "GET", `${course}?date=2026-02-30`);
    expect(get.statusCode).toBe(403);
    const put = await call(app, "PUT", course, { session_date: "nope" });
    expect(put.statusCode).toBe(403);
  });

  it.each<Role>(["Instructor", "Administrator"])("a %s on /mine is 403", async (role) => {
    const { app, connect } = build(role);
    const response = await call(app, "GET", "/api/attendance/mine");
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("an administrator cannot record attendance (403)", async () => {
    const { app, connect } = build("Administrator");
    const response = await call(app, "PUT", course, validSave);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("analytics is closed to students (403) and open to staff", async () => {
    const { app, connect } = build("Student");
    const response = await call(app, "GET", `/api/analytics/courses/${id}`);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
    const staff = await call(build("Instructor").app, "GET", `/api/analytics/courses/${id}`);
    expect(staff.statusCode).not.toBe(403);
    expect(staff.statusCode).not.toBe(401);
  });

  it("analytics rejects a bad course uuid with 400", async () => {
    const response = await call(build("Instructor").app, "GET", "/api/analytics/courses/nope");
    expect(response.statusCode).toBe(400);
  });
});

describe("attendance validation", () => {
  const course = `/api/attendance/courses/${id}`;
  const record = { student_id: other, status: "Present" };
  const save = (payload: object) => call(build("Instructor").app, "PUT", course, payload);

  it.each([
    ["an impossible date (Feb 30)", "?date=2026-02-30"],
    ["an impossible date (month 13)", "?date=2026-13-01"],
    ["a non-leap Feb 29", "?date=2026-02-29"],
    ["a missing date", ""],
    ["an empty date", "?date="],
    ["a free-text date", "?date=tomorrow"],
    ["a date without padding", "?date=2026-3-2"],
    ["a date with a time", "?date=2026-03-02T00:00:00Z"],
    ["an extra parameter", "?date=2026-03-02&extra=1"],
  ])("GET roster rejects %s with 400", async (_name, query) => {
    const response = await call(build("Instructor").app, "GET", `${course}${query}`);
    expect(response.statusCode).toBe(400);
  });

  it("GET roster for a bad course uuid is 400", async () => {
    const response = await call(
      build("Instructor").app,
      "GET",
      "/api/attendance/courses/nope?date=2026-03-02",
    );
    expect(response.statusCode).toBe(400);
  });

  it("an administrator also gets 400 for an impossible date", async () => {
    const response = await call(build("Administrator").app, "GET", `${course}?date=2026-02-30`);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["an impossible date", { session_date: "2026-02-30", records: [record] }],
    ["a missing date", { records: [record] }],
    ["a missing records list", { session_date: "2026-03-02" }],
    ["an empty records list", { session_date: "2026-03-02", records: [] }],
    ["a bad date format", { session_date: "03/02/2026", records: [record] }],
    ["a bad status", { session_date: "2026-03-02", records: [{ ...record, status: "Tardy" }] }],
    [
      "a lowercase status",
      { session_date: "2026-03-02", records: [{ ...record, status: "present" }] },
    ],
    ["a missing status", { session_date: "2026-03-02", records: [{ student_id: other }] }],
    [
      "a bad student uuid",
      { session_date: "2026-03-02", records: [{ ...record, student_id: "x" }] },
    ],
    [
      "oversize remarks",
      { session_date: "2026-03-02", records: [{ ...record, remarks: "r".repeat(501) }] },
    ],
    ["an extra record field", { session_date: "2026-03-02", records: [{ ...record, grade: 1 }] }],
    ["an extra body field", { session_date: "2026-03-02", records: [record], course_id: id }],
  ])("PUT rejects %s with 400", async (_name, payload) => {
    const response = await save(payload);
    expect(response.statusCode).toBe(400);
  });

  it("PUT rejects more than 500 records with 400 (the route raises the body limit)", async () => {
    const response = await save({
      session_date: "2026-03-02",
      records: Array.from({ length: 501 }, (_, i) => ({
        student_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        status: "Present",
      })),
    });
    expect(response.statusCode).toBe(400);
  });

  it("PUT rejects a future date with 400", async () => {
    const response = await save({ session_date: "2099-01-01", records: [record] });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: string }).error).toMatch(/future/i);
  });

  it("PUT rejects the same student twice (case-insensitively) with 400", async () => {
    const response = await save({
      session_date: "2026-03-02",
      records: [
        { student_id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", status: "Present" },
        { student_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "Absent" },
      ],
    });
    expect(response.statusCode).toBe(400);
  });

  it("PUT with a valid body reaches the database layer (not 400)", async () => {
    const { app, connect } = build("Instructor");
    const response = await call(app, "PUT", course, {
      session_date: "2026-03-02",
      records: [record],
    });
    expect(response.statusCode).not.toBe(400);
    expect(connect).toHaveBeenCalled();
  });
});

describe("terms", () => {
  const valid = { name: "AY 2099-2100 1st Sem", starts_on: "2099-08-01", ends_on: "2099-12-15" };
  const create = (payload: object, role: Role = "Administrator") =>
    call(build(role).app, "POST", "/api/admin/terms", payload);

  it.each<[Method, string, object?]>([
    ["GET", "/api/admin/terms"],
    ["POST", "/api/admin/terms", valid],
    ["PUT", `/api/admin/terms/${id}`, valid],
    ["POST", `/api/admin/terms/${id}/current`],
  ])("a student on %s %s is 403", async (method, url, payload) => {
    const { app, connect } = build("Student");
    const response = await call(app, method, url, payload);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it("an instructor cannot create a term (403)", async () => {
    const response = await create(valid, "Instructor");
    expect(response.statusCode).toBe(403);
  });

  it.each([
    ["a missing name", { starts_on: valid.starts_on, ends_on: valid.ends_on }],
    ["a missing start", { name: "T", ends_on: valid.ends_on }],
    ["a missing end", { name: "T", starts_on: valid.starts_on }],
    ["an empty name", { ...valid, name: "" }],
    ["a blank name", { ...valid, name: "   " }],
    ["an oversize name", { ...valid, name: "n".repeat(61) }],
    ["an unpadded date", { ...valid, starts_on: "2099-8-1" }],
    ["a date with a time", { ...valid, ends_on: "2099-12-15T00:00:00Z" }],
    ["a slash date", { ...valid, starts_on: "08/01/2099" }],
    ["a numeric date", { ...valid, starts_on: 20990801 }],
    ["an extra field", { ...valid, is_current: true }],
  ])("POST rejects %s with 400", async (_name, payload) => {
    const response = await create(payload);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["Feb 30", { ...valid, starts_on: "2099-02-30" }],
    ["month 13", { ...valid, ends_on: "2099-13-01" }],
    ["day 00", { ...valid, starts_on: "2099-08-00" }],
    ["a non-leap Feb 29", { ...valid, starts_on: "2099-02-29", ends_on: "2099-12-01" }],
    ["an end before the start", { ...valid, starts_on: "2099-12-15", ends_on: "2099-08-01" }],
    ["an end equal to the start", { ...valid, ends_on: valid.starts_on }],
  ])("POST rejects %s with 422", async (_name, payload) => {
    const response = await create(payload);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toHaveProperty("error");
  });

  it("PUT applies the same date rules (422) and schema rules (400)", async () => {
    const { app } = build("Administrator");
    const bad = await call(app, "PUT", `/api/admin/terms/${id}`, {
      ...valid,
      starts_on: "2099-02-30",
    });
    expect(bad.statusCode).toBe(422);
    const extra = await call(app, "PUT", `/api/admin/terms/${id}`, { ...valid, id });
    expect(extra.statusCode).toBe(400);
  });

  it("PUT and set-current reject a bad uuid with 400", async () => {
    const { app } = build("Administrator");
    const put = await call(app, "PUT", "/api/admin/terms/not-a-uuid", valid);
    expect(put.statusCode).toBe(400);
    const current = await call(app, "POST", "/api/admin/terms/not-a-uuid/current");
    expect(current.statusCode).toBe(400);
  });

  it("a valid body passes validation and reaches the database layer", async () => {
    const { app, connect } = build("Administrator");
    const response = await call(app, "POST", "/api/admin/terms", valid);
    expect(response.statusCode).not.toBe(400);
    expect(response.statusCode).not.toBe(422);
    expect(connect).not.toHaveBeenCalled(); // plain pool.query, answered by the stub
  });

  it("a leap-day term is accepted", async () => {
    const response = await create({ ...valid, starts_on: "2096-02-29", ends_on: "2096-06-01" });
    expect(response.statusCode).not.toBe(422);
    expect(response.statusCode).not.toBe(400);
  });
});

describe("admin paginated lists", () => {
  const lists = ["accounts", "courses", "enrollments"] as const;

  it.each(lists)("a student on /api/admin/%s is 403", async (list) => {
    const { app, connect } = build("Student");
    const response = await call(app, "GET", `/api/admin/${list}`);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  const bad = [
    ["page=0"],
    ["page=-1"],
    ["page=1.5"],
    ["page=abc"],
    ["page="],
    ["page=10001"],
    ["page=99999999"],
    ["pageSize=0"],
    ["pageSize=101"],
    ["pageSize=1000"],
    ["pageSize=10001"],
    ["pageSize=-5"],
    ["pageSize=abc"],
    ["pageSize=1e2"],
    ["pageSize="],
    ["unknown=1"],
    [`q=${"x".repeat(101)}`],
  ];
  describe.each(lists)("/api/admin/%s", (list) => {
    it.each(bad)("rejects ?%s with 400", async (query) => {
      const { app, connect } = build("Administrator");
      const response = await call(app, "GET", `/api/admin/${list}?${query}`);
      expect(response.statusCode).toBe(400);
      expect(connect).not.toHaveBeenCalled();
    });

    it.each([
      ["page=1"],
      ["page=10000"],
      ["pageSize=1"],
      ["pageSize=100"],
      ["q=" + "x".repeat(100)],
    ])("accepts ?%s (reaches the database layer)", async (query) => {
      const { app, connect } = build("Administrator");
      const response = await call(app, "GET", `/api/admin/${list}?${query}`);
      expect(response.statusCode).not.toBe(400);
      expect(connect).toHaveBeenCalled();
    });
  });

  it.each([
    ["accounts", "role=Root"],
    ["accounts", "role=student"],
    ["accounts", "status=Deleted"],
    ["courses", "status=Deleted"],
    ["courses", "termId=not-a-uuid"],
    ["courses", "termId=ALL"],
    ["enrollments", "courseId=all"],
    ["enrollments", "courseId=not-a-uuid"],
    ["enrollments", "status=Pending"],
  ])("/api/admin/%s rejects ?%s with 400", async (list, query) => {
    const response = await call(build("Administrator").app, "GET", `/api/admin/${list}?${query}`);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["courses", "termId=all"],
    ["courses", `termId=${id}`],
    ["accounts", "role=Administrator&status=Inactive"],
    ["enrollments", `courseId=${id}&status=Active`],
  ])("/api/admin/%s accepts ?%s", async (list, query) => {
    const response = await call(build("Administrator").app, "GET", `/api/admin/${list}?${query}`);
    expect(response.statusCode).not.toBe(400);
  });
});

describe("admin csv import", () => {
  const paths = ["students", "enrollments"] as const;
  const studentsHeader = "name,email,password";
  const url = (kind: string) => `/api/admin/import/${kind}`;

  it.each(paths)("a student cannot import %s (403)", async (kind) => {
    const { app, connect } = build("Student");
    const response = await call(app, "POST", url(kind), { csv: "a,b" });
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(paths)("an instructor cannot import %s (403)", async (kind) => {
    const response = await call(build("Instructor").app, "POST", url(kind), { csv: "a,b" });
    expect(response.statusCode).toBe(403);
  });

  describe.each(paths)("%s body validation", (kind) => {
    const post = (payload: object | undefined) =>
      call(build("Administrator").app, "POST", url(kind), payload);

    it.each([
      ["a missing csv", { dry_run: true }],
      ["an empty body object", {}],
      ["an empty csv", { csv: "" }],
      ["a non-string csv", { csv: 5 }],
      ["a null csv", { csv: null }],
      ["a non-boolean dry_run", { csv: "a,b", dry_run: "yes" }],
      ["a numeric dry_run", { csv: "a,b", dry_run: 1 }],
      ["an extra field", { csv: "a,b", role: "Administrator" }],
      ["a csv over 1 MiB", { csv: "a".repeat(1048577) }],
    ])("rejects %s with 400", async (_name, payload) => {
      const response = await post(payload);
      expect(response.statusCode).toBe(400);
    });

    it("rejects no body with 400", async () => {
      const response = await post(undefined);
      expect(response.statusCode).toBe(400);
    });

    it("rejects a body larger than the route limit with 413", async () => {
      const response = await post({ csv: "a".repeat(2 * 1048576 + 8192) });
      expect(response.statusCode).toBe(413);
    });

    it("accepts a csv of exactly 1 MiB at the schema layer (rejects only its content)", async () => {
      const response = await post({ csv: "a".repeat(1048576) });
      expect(response.statusCode).toBe(400);
      expect((response.json() as { error: string }).error).toMatch(/header/i);
    });

    it("rejects an unreadable csv (unterminated quote) with 400", async () => {
      const response = await post({ csv: '"name,email' });
      expect(response.statusCode).toBe(400);
      expect((response.json() as { error: string }).error).toMatch(/could not be read/i);
    });

    it("rejects a csv holding only blank lines with 400", async () => {
      const response = await post({ csv: "\n\n\r\n" });
      expect(response.statusCode).toBe(400);
    });

    it("rejects a wrong header with 400 and names the expected columns", async () => {
      const response = await post({ csv: "foo,bar\n1,2" });
      expect(response.statusCode).toBe(400);
      expect((response.json() as { error: string }).error).toMatch(/header/i);
    });

    it("rejects a header with an extra column with 400", async () => {
      const header = kind === "students" ? `${studentsHeader},role` : "email,course_code,extra";
      const response = await post({ csv: `${header}\n` });
      expect(response.statusCode).toBe(400);
    });

    it("rejects more than 2000 rows with 400", async () => {
      const header = kind === "students" ? studentsHeader : "email,course_code";
      const row =
        kind === "students" ? "N,n@example.test,a-long-password-12" : "n@example.test,CS1";
      const rows = Array.from({ length: 2001 }, () => row).join("\n");
      const response = await post({ csv: `${header}\n${rows}` });
      expect(response.statusCode).toBe(400);
      expect((response.json() as { error: string }).error).toMatch(/2000/);
    });

    it("accepts a header in any order, case and BOM (reaches the database layer)", async () => {
      const header = kind === "students" ? " Password ,NAME,Email" : "COURSE_CODE, Email";
      const { app, query } = build("Administrator");
      const response = await call(app, "POST", url(kind), {
        csv: `\uFEFF${header}\r\n`,
        dry_run: true,
      });
      expect(response.statusCode).not.toBe(400);
      expect(query).toHaveBeenCalled();
    });
  });
});
