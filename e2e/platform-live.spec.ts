import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { createActivity, createFixture, headers, live, signIn } from "./live-helpers";

const skipReason = "Requires a running LMS and Supabase.";
const mailDir = process.env.LMS_MAIL_CAPTURE_DIR;
const generic = "If that account exists, a reset link has been sent.";
const bogusId = "00000000-0000-4000-8000-000000000000";
const sidebar = (page: Page, name: string) =>
  page.locator(".sidebar").getByRole("button", { name, exact: true });
const toast = (page: Page) => page.locator(".toast").last();

type Mail = { name: string; to: string; subject: string; text: string };

/** Captured mails for one address, newest first. Files start with Date.now(), so names sort by time. */
async function mailsTo(to: string): Promise<Mail[]> {
  if (!mailDir) return [];
  let names: string[];
  try {
    names = await readdir(mailDir);
  } catch {
    return [];
  }
  const found: Mail[] = [];
  for (const name of names
    .filter((file) => file.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, 300)) {
    try {
      const mail = JSON.parse(await readFile(join(mailDir, name), "utf8")) as Omit<Mail, "name">;
      if (mail.to?.toLowerCase() === to.toLowerCase()) found.push({ name, ...mail });
    } catch {
      // A file that is still being written is picked up on the next poll.
    }
  }
  return found;
}

async function newestMail(to: string) {
  let mail: Mail | undefined;
  await expect
    .poll(async () => (mail = (await mailsTo(to))[0]), { timeout: 15000, message: `mail to ${to}` })
    .toBeTruthy();
  return mail!;
}

async function unreadOf(request: APIRequestContext) {
  const response = await request.get("/api/notifications");
  expect(response.status()).toBe(200);
  return (await response.json()).unread as number;
}

const bell = (page: Page, unread: number) =>
  page.getByRole("button", { name: `Notifications, ${unread} unread`, exact: true });

// Password reset --------------------------------------------------------------------------------
test("password reset: request, set a new password, old session ends, link works once", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.skip(!mailDir, "Set LMS_MAIL_CAPTURE_DIR to the API's MAIL_CAPTURE_DIR.");
  test.setTimeout(240000);
  const baseURL = info.project.use.baseURL!;
  const fx = await createFixture(browser, baseURL, "Reset");
  const extra: BrowserContext[] = [];
  const fresh = async () => {
    const context = await browser.newContext({ baseURL });
    extra.push(context);
    return { context, page: await context.newPage() };
  };
  const newPassword = `${fx.password}-new`;
  try {
    const old = await fx.open(fx.student);
    expect((await old.request.get("/api/auth/session")).status()).toBe(200);

    // Ask for a link through the sign-in page.
    const { page } = await fresh();
    await page.goto("/");
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await expect(
      page.getByRole("heading", { name: "Reset your password", level: 2 }),
    ).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(fx.student.email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText(generic)).toBeVisible();

    const mail = await newestMail(fx.student.email);
    expect(mail.subject).toBe("Reset your PUP LMS password");
    const link = mail.text.match(/https?:\/\/\S+\/reset-password\?token=[a-f0-9]{64}/)?.[0];
    expect(link, "the mail should hold a reset link").toBeTruthy();
    const target = new URL(link!);
    const path = `${target.pathname}${target.search}`;

    // The link opens the reset form; a mismatch is refused client-side.
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "Reset your password", level: 2 }),
    ).toBeVisible();
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password", { exact: true }).fill(`${newPassword}-x`);
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page.getByRole("alert")).toContainText("The two passwords do not match.");

    await page.getByLabel("Confirm new password", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page.getByRole("heading", { name: "Password updated" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Your password has been changed.");

    // The old session is gone, the old password no longer works, the new one does.
    expect((await old.request.get("/api/auth/session")).status()).toBe(401);
    const oldLogin = await page.request.post("/api/auth/login", {
      headers,
      data: { email: fx.student.email, password: fx.password },
    });
    expect(oldLogin.status()).toBe(401);
    await page.getByRole("button", { name: "Back to sign in" }).click();
    await signIn(page, fx.student.email, newPassword);
    await expect(page.locator(".app-shell")).toBeVisible();

    // The link works once.
    const again = await fresh();
    await again.page.goto(path);
    await again.page.getByLabel("New password", { exact: true }).fill(`${newPassword}-2`);
    await again.page.getByLabel("Confirm new password", { exact: true }).fill(`${newPassword}-2`);
    await again.page.getByRole("button", { name: "Reset password" }).click();
    await expect(again.page.getByRole("alert")).toContainText(
      "This reset link is invalid or has expired.",
    );
    expect(
      (
        await again.page.request.post("/api/auth/password-reset/confirm", {
          headers,
          data: { token: "0".repeat(64), new_password: `${newPassword}-3` },
        })
      ).status(),
      "a well-formed but unknown token",
    ).toBe(400);

    // An unknown address gets the same message and no mail.
    const ghost = `unknown-${fx.run}@example.test`;
    const stranger = await fresh();
    await stranger.page.goto("/");
    await stranger.page.getByRole("button", { name: "Forgot password?" }).click();
    await stranger.page.getByLabel("Email", { exact: true }).fill(ghost);
    await stranger.page.getByRole("button", { name: "Send reset link" }).click();
    await expect(stranger.page.getByText(generic)).toBeVisible();
    expect(await mailsTo(ghost)).toEqual([]);
  } finally {
    for (const context of extra) await context.close().catch(() => undefined);
    await fx.cleanup();
  }
});

// Notifications, search, attendance, analytics ---------------------------------------------------
test("platform: notifications, search, attendance and analytics end to end", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(420000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Platform");
  try {
    const teacher = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const peer = await fx.open(fx.peer); // Not enrolled in the course.

    // ---- Notifications -------------------------------------------------------------------
    const before = await unreadOf(student.request);
    const announcement = `Notice ${fx.run}`;
    const posted = await teacher.request.post("/api/announcements", {
      headers,
      data: { course_id: fx.course.id, title: announcement, body: "Read this carefully." },
    });
    expect(posted.status(), await posted.text()).toBe(201);
    const activityTitle = `Notify activity ${fx.run}`;
    const activityId = await createActivity(teacher.request, fx.course.id, {
      title: activityTitle,
    });
    expect(await unreadOf(student.request)).toBe(before + 2);
    expect(await unreadOf(peer.request), "a student outside the course is not notified").toBe(0);
    expect(
      (
        (await (await peer.request.get("/api/notifications")).json()).notifications as {
          title: string;
        }[]
      ).some((item) => item.title.includes(fx.run)),
    ).toBe(false);

    await student.reload();
    await expect(bell(student, before + 2)).toBeVisible();
    await bell(student, before + 2).click();
    const panel = student.locator(".notification-panel");
    await expect(panel).toContainText(announcement);
    await expect(panel).toContainText(activityTitle);
    await panel.locator(".notification-item").filter({ hasText: activityTitle }).click();
    await expect(bell(student, before + 1)).toBeVisible();
    await expect(panel).toHaveCount(0); // The panel closes after a click.
    await expect(student.getByRole("heading", { name: /Activities/, level: 1 })).toBeVisible();

    await bell(student, before + 1).click();
    await panel.getByRole("button", { name: "Mark all as read" }).click();
    await expect(bell(student, 0)).toBeVisible();
    await expect(panel.getByRole("button", { name: "Mark all as read" })).toBeDisabled();
    expect(await unreadOf(student.request)).toBe(0);
    await student.reload();
    await expect(bell(student, 0)).toBeVisible(); // The state was saved on the server.

    // ---- Global search -------------------------------------------------------------------
    const searchBox = (page: Page) => page.getByLabel("Search courses, materials");
    await searchBox(student).fill(fx.run);
    const results = student.getByRole("region", { name: "Search results" });
    // Courses come first; the activity and announcement from above also match the run id.
    await expect(results.getByRole("button").first()).toContainText(fx.course.name);
    await expect(results.getByRole("button").first()).toContainText(fx.course.code);
    await searchBox(student).press("Enter");
    await expect(student.getByRole("heading", { name: fx.course.name, level: 1 })).toBeVisible();
    await expect(searchBox(student)).toHaveValue("");

    await searchBox(peer).fill(fx.run);
    await expect(peer.getByRole("region", { name: "Search results" })).toContainText(
      "No results for",
    );
    const peerSearch = await peer.request.get(
      `/api/search?q=${encodeURIComponent(fx.course.code)}`,
    );
    expect(peerSearch.status()).toBe(200);
    const peerResults = await peerSearch.json();
    expect(peerResults.courses).toEqual([]);
    expect(peerResults.activities).toEqual([]);
    const ownSearch = await student.request.get(
      `/api/search?q=${encodeURIComponent(fx.course.code)}`,
    );
    expect(((await ownSearch.json()).courses as { id: string }[]).map((c) => c.id)).toEqual([
      fx.course.id,
    ]);
    expect((await student.request.get("/api/search?q=a")).status()).toBe(400);
    expect((await student.request.get(`/api/search?q=${"a".repeat(101)}`)).status()).toBe(400);

    // ---- Attendance ----------------------------------------------------------------------
    const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
    await sidebar(teacher, "Attendance").click();
    await expect(
      teacher.getByRole("heading", { name: "Attendance", level: 1, exact: true }),
    ).toBeVisible();
    const entry = teacher.getByLabel(`Attendance for ${fx.student.name}`);
    await expect(entry).toBeVisible();
    const today = await teacher.getByLabel("Session date").inputValue();
    await expect(entry).toHaveValue("Present");
    await teacher.getByRole("button", { name: "Save attendance" }).click();
    await expect(toast(teacher)).toContainText("Attendance saved.");

    await teacher.getByLabel("Session date").fill(past);
    await expect(teacher.locator("caption", { hasText: `roster for ${past}` })).toBeAttached();
    await entry.selectOption("Absent");
    await teacher.getByLabel(`Remarks for ${fx.student.name}`).fill("Sick");
    await teacher.getByRole("button", { name: "Save attendance" }).click();
    await expect
      .poll(async () => {
        const day = await teacher.request.get(
          `/api/attendance/courses/${fx.course.id}?date=${past}`,
        );
        return (await day.json()).students[0]?.status;
      })
      .toBe("Absent");

    const summaryCard = teacher
      .locator("section.card")
      .filter({ has: teacher.getByRole("heading", { name: "Attendance summary" }) });
    await expect(
      summaryCard.getByRole("columnheader", { name: "Attendance rate (2 sessions)" }),
    ).toBeVisible();
    await expect(
      summaryCard.locator("tbody tr").filter({ hasText: fx.student.name }).locator("td"),
    ).toHaveText(["1", "0", "1", "0", /50/]);
    const summary = await (
      await teacher.request.get(`/api/attendance/courses/${fx.course.id}/summary`)
    ).json();
    expect(summary.sessions).toBe(2);
    expect(summary.students).toHaveLength(1);
    expect(summary.students[0]).toMatchObject({ present: 1, absent: 1, late: 0, excused: 0 });

    // Reload persistence of a saved day.
    await teacher.reload();
    await sidebar(teacher, "Attendance").click();
    await teacher.getByLabel("Session date").fill(past);
    await expect(teacher.getByLabel(`Attendance for ${fx.student.name}`)).toHaveValue("Absent");
    await expect(teacher.getByLabel(`Remarks for ${fx.student.name}`)).toHaveValue("Sick");

    // The student sees their own record.
    await sidebar(student, "My Attendance").click();
    await expect(student.getByRole("heading", { name: "My Attendance", level: 1 })).toBeVisible();
    const mine = student.locator("section.card").filter({ hasText: fx.course.code });
    await expect(mine).toContainText("Present 1");
    await expect(mine).toContainText("Absent 1");
    await expect(mine).toContainText("2 sessions recorded");
    await expect(mine.locator("tbody tr")).toHaveCount(2);
    await expect(mine.locator("tbody tr").filter({ hasText: "Absent" })).toContainText("Sick");

    // Access rules.
    const dayUrl = `/api/attendance/courses/${fx.course.id}?date=${today}`;
    expect([403, 404]).toContain((await peer.request.get(dayUrl)).status());
    expect(
      (await peer.request.get(`/api/attendance/courses/${fx.course.id}/summary`)).status(),
    ).toBe(403);
    expect((await student.request.get(dayUrl)).status()).toBe(403);
    expect((await teacher.request.get("/api/attendance/mine")).status()).toBe(403);
    expect((await fx.api.get(dayUrl)).status(), "administrators can read").toBe(200);
    const adminSave = await fx.api.put(`/api/attendance/courses/${fx.course.id}`, {
      headers,
      data: { session_date: today, records: [{ student_id: fx.student.id, status: "Excused" }] },
    });
    expect(adminSave.status()).toBe(403);
    expect(
      (
        await teacher.request.put(`/api/attendance/courses/${fx.course.id}`, {
          headers,
          data: {
            session_date: "2026-02-30",
            records: [{ student_id: fx.student.id, status: "Present" }],
          },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await teacher.request.put(`/api/attendance/courses/${fx.course.id}`, {
          headers,
          data: { session_date: past, records: [{ student_id: fx.peer.id, status: "Present" }] },
        })
      ).status(),
      "a student who is not enrolled",
    ).toBe(400);
    const afterAdmin = await (
      await teacher.request.get(`/api/attendance/courses/${fx.course.id}?date=${today}`)
    ).json();
    expect(afterAdmin.students[0].status, "the admin write changed nothing").toBe("Present");

    // ---- Analytics -----------------------------------------------------------------------
    const submitted = await student.request.post(
      `/api/learning/courses/${fx.course.id}/activities/${activityId}/submit`,
      { headers, data: { response: "My answer." } },
    );
    expect(submitted.status(), await submitted.text()).toBe(201);
    await sidebar(teacher, "Analytics").click();
    await expect(
      teacher.getByRole("heading", { name: "Course Analytics", level: 1 }),
    ).toBeVisible();
    await expect(teacher.getByText("1 students enrolled")).toBeVisible();
    const row = teacher.locator(".platform-table tbody tr").filter({ hasText: activityTitle });
    await expect(row).toContainText("1 / 1");
    await expect(row).toContainText("100%");
    const analytics = await (
      await teacher.request.get(`/api/analytics/courses/${fx.course.id}`)
    ).json();
    expect(analytics.enrolled).toBe(1);
    const stat = (analytics.activities as { id: string; submitted: number }[]).find(
      (item) => item.id === activityId,
    );
    expect(stat?.submitted).toBe(1);
    expect((await student.request.get(`/api/analytics/courses/${fx.course.id}`)).status()).toBe(
      403,
    );
    expect((await peer.request.get(`/api/analytics/courses/${fx.course.id}`)).status()).toBe(403);
    expect((await fx.api.get(`/api/analytics/courses/${fx.course.id}`)).status()).toBe(200);
    expect((await teacher.request.get(`/api/analytics/courses/${bogusId}`)).status()).toBe(404);
  } finally {
    await fx.cleanup();
  }
});

// Admin: terms, paginated lists, CSV import ----------------------------------------------------
test("admin: terms, paginated accounts and CSV import", async ({ browser }, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(420000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Bulk");
  const emails = [`imp1-${fx.run}@example.test`, `imp2-${fx.run}@example.test`];
  const names = [`Import One ${fx.run}`, `Import, Two ${fx.run}`]; // A comma needs quoting.
  const studentsCsv = [
    "name,email,password",
    `${names[0]},${emails[0]},${fx.password}`,
    `"${names[1]}",${emails[1]},${fx.password}`,
  ].join("\r\n");
  const enrollCsv = [
    "email,course_code",
    `${emails[0]},${fx.course.code.toLowerCase()}`,
    `${emails[1]},${fx.course.code}`,
  ].join("\n");
  type Outcome = {
    created: number;
    skipped: { row: number; email: string; reason: string }[];
    errors: { row: number; reason: string }[];
  };
  const importCsv = async (kind: "students" | "enrollments", csv: string, dry_run?: boolean) => {
    const response = await fx.api.post(`/api/admin/import/${kind}`, {
      headers,
      data: dry_run === undefined ? { csv } : { csv, dry_run },
    });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()) as Outcome;
  };
  const accountsFor = async (q: string, query = "") => {
    const response = await fx.api.get(`/api/admin/accounts?q=${encodeURIComponent(q)}${query}`);
    expect(response.status()).toBe(200);
    return (await response.json()) as {
      items: { id: string; email: string; status: string; name: string }[];
      total: number;
      page: number;
      pageSize: number;
    };
  };
  try {
    // ---- Terms ---------------------------------------------------------------------------
    const termName = `E2E Term ${fx.run}`;
    const renamed = `E2E Term ${fx.run} renamed`;
    await fx.admin.getByRole("button", { name: "Terms", exact: true }).click();
    await fx.admin.getByRole("button", { name: "Add term" }).click();
    await fx.admin.getByLabel("Term name", { exact: true }).fill(termName);
    await fx.admin.getByLabel("Starts on", { exact: true }).fill("2098-08-01");
    await fx.admin.getByLabel("Ends on", { exact: true }).fill("2098-12-15");
    await fx.admin.getByRole("button", { name: "Save term" }).click();
    await expect(toast(fx.admin)).toContainText("Term added.");
    const termRow = (name: string) =>
      fx.admin
        .locator(".admin-data-table tbody tr")
        .filter({ has: fx.admin.getByRole("rowheader", { name, exact: true }) });
    await expect(termRow(termName)).toBeVisible();
    await expect(termRow(termName)).toContainText("2098");
    await expect(termRow(termName)).not.toContainText("Current");

    await fx.admin.getByRole("button", { name: `Edit term ${termName}`, exact: true }).click();
    await fx.admin.getByLabel("Term name", { exact: true }).fill(renamed);
    await fx.admin.getByLabel("Ends on", { exact: true }).fill("2098-12-20");
    await fx.admin.getByRole("button", { name: "Save term" }).click();
    await expect(toast(fx.admin)).toContainText("Term updated.");
    await expect(termRow(renamed)).toBeVisible();
    await expect(termRow(renamed)).toContainText("Dec 20, 2098");
    await expect(termRow(termName)).toHaveCount(0);

    const list = (await (await fx.api.get("/api/admin/terms")).json()) as {
      id: string;
      name: string;
      is_current: boolean;
      starts_on: string;
      ends_on: string;
    }[];
    const term = list.find((item) => item.name === renamed);
    expect(term).toMatchObject({
      is_current: false,
      starts_on: "2098-08-01",
      ends_on: "2098-12-20",
    });
    // Never switch the shared database's current term; only the unknown-id path is exercised.
    const missing = await fx.api.post(`/api/admin/terms/${bogusId}/current`, { headers });
    expect(missing.status()).toBe(404);
    expect(
      (
        (await (await fx.api.get("/api/admin/terms")).json()) as {
          id: string;
          is_current: boolean;
        }[]
      ).filter((item) => item.is_current).length,
    ).toBeLessThanOrEqual(1);
    const bad = await fx.api.post("/api/admin/terms", {
      headers,
      data: { name: `E2E bad ${fx.run}`, starts_on: "2098-02-30", ends_on: "2098-12-15" },
    });
    expect(bad.status()).toBe(422);
    const duplicate = await fx.api.post("/api/admin/terms", {
      headers,
      data: { name: renamed, starts_on: "2098-08-01", ends_on: "2098-12-15" },
    });
    expect(duplicate.status()).toBe(409);
    expect((await fx.api.get("/api/terms/current")).status()).toBe(200);
    expect((await (await fx.open(fx.student)).request.get("/api/admin/terms")).status()).toBe(403);

    // ---- Paginated accounts --------------------------------------------------------------
    const found = await accountsFor(fx.student.email);
    expect(found.total).toBe(1);
    expect(found.items.map((item) => item.id)).toEqual([fx.student.id]);
    const second = await accountsFor(fx.student.email, "&page=2&pageSize=1");
    expect(second.items).toEqual([]);
    expect(second.total).toBe(1);
    expect((await accountsFor(`nobody-${fx.run}-nothing`)).total).toBe(0);
    const everyone = await accountsFor("", "&pageSize=1");
    expect(everyone.items).toHaveLength(1);
    expect(everyone.total).toBeGreaterThan(1);
    for (const query of [
      "page=0",
      "page=10001",
      "pageSize=0",
      "pageSize=101",
      "pageSize=abc",
      "page=x",
    ])
      expect((await fx.api.get(`/api/admin/accounts?${query}`)).status(), query).toBe(400);

    await fx.admin.getByRole("button", { name: "User Management" }).click();
    await fx.admin.getByLabel("Search accounts").fill(fx.student.email);
    await expect(fx.admin.locator(".admin-record")).toHaveCount(1);
    await expect(fx.admin.locator(".admin-record")).toContainText(fx.student.name);

    // ---- CSV import: students ------------------------------------------------------------
    await fx.admin.getByRole("button", { name: "Bulk import" }).click();
    const card = fx.admin.locator("article.admin-import-card").filter({
      has: fx.admin.getByRole("heading", { name: "Students", exact: true }),
    });
    await card.getByLabel("CSV data").fill(studentsCsv);
    await card.getByRole("button", { name: "Preview (dry run)" }).click();
    await expect(card.getByRole("status")).toContainText("2 would be created");
    await expect(card.getByRole("status")).toContainText("0 skipped");
    expect((await accountsFor(emails[0]!)).total, "the UI preview stores nothing").toBe(0);
    const dry = await importCsv("students", studentsCsv, true);
    expect(dry).toEqual({ created: 2, skipped: [], errors: [] });
    expect((await accountsFor(emails[0]!)).total, "a dry run stores nothing").toBe(0);

    fx.admin.once("dialog", (dialog) => void dialog.accept());
    await card.getByRole("button", { name: "Import", exact: true }).click();
    await expect(toast(fx.admin)).toContainText("Imported 2 students.");
    expect((await accountsFor(emails[0]!)).total).toBe(1);
    expect((await accountsFor(emails[1]!)).items[0]).toMatchObject({
      name: names[1],
      status: "Active",
    });

    const again = await importCsv("students", studentsCsv);
    expect(again.created).toBe(0);
    expect(again.skipped.map((item) => item.email)).toEqual(emails);
    expect(again.skipped.every((item) => /already registered/i.test(item.reason))).toBe(true);

    const invalid = await importCsv(
      "students",
      `name,email,password\nBad Row ${fx.run},not-an-email,${fx.password}\nShort ${fx.run},short-${fx.run}@example.test,tiny`,
    );
    expect(invalid.created).toBe(0);
    expect(invalid.errors.map((item) => item.row)).toEqual([2, 3]);

    // ---- CSV import: enrollments ---------------------------------------------------------
    const enrollDry = await importCsv("enrollments", enrollCsv, true);
    expect(enrollDry).toEqual({ created: 2, skipped: [], errors: [] });
    const enrolled = await importCsv("enrollments", enrollCsv);
    expect(enrolled).toEqual({ created: 2, skipped: [], errors: [] });
    const reimport = await importCsv("enrollments", enrollCsv);
    expect(reimport.created).toBe(0);
    expect(reimport.skipped).toHaveLength(2);
    const roster = await (
      await fx.api.get(`/api/admin/enrollments?courseId=${fx.course.id}&pageSize=100`)
    ).json();
    expect(roster.total).toBe(3); // The fixture student plus the two imported students.
    const unknown = await importCsv(
      "enrollments",
      `email,course_code\n${emails[0]},NOPE-${fx.run}\nghost-${fx.run}@example.test,${fx.course.code}`,
    );
    expect(unknown.created).toBe(0);
    expect(unknown.skipped).toHaveLength(2);

    // Import limits and access.
    expect(
      (
        await fx.api.post("/api/admin/import/students", { headers, data: { dry_run: true } })
      ).status(),
    ).toBe(400);
    expect(
      (
        await fx.api.post("/api/admin/import/students", { headers, data: { csv: "a,b\n1,2" } })
      ).status(),
    ).toBe(400);
    expect(
      (
        await fx.api.post("/api/admin/import/students", {
          headers,
          data: { csv: "a".repeat(1048577) },
        })
      ).status(),
    ).toBe(400);
    const learner = await fx.open(fx.student);
    expect(
      (
        await learner.request.post("/api/admin/import/students", {
          headers,
          data: { csv: studentsCsv },
        })
      ).status(),
    ).toBe(403);
  } finally {
    // The fixture only knows its own accounts, so deactivate the imported ones here.
    const imported = await fx.api
      .get(`/api/admin/accounts?q=${encodeURIComponent(`-${fx.run}@example.test`)}&pageSize=100`)
      .then(
        (response) =>
          response.json() as Promise<{
            items: { id: string; name: string; email: string; status: string }[];
          }>,
      )
      .catch(() => ({ items: [] }));
    for (const user of imported.items.filter(
      (item) => /^(imp[12]|short)-/.test(item.email) && item.status === "Active",
    ))
      await fx.api
        .put(`/api/admin/accounts/${user.id}`, {
          headers,
          data: { name: user.name, email: user.email, status: "Inactive" },
        })
        .catch(() => undefined);
    await fx.cleanup();
  }
});
