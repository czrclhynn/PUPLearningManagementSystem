import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createActivity, createFixture, headers, live, signIn } from "./live-helpers";

const skipReason = "Requires a running LMS and Supabase.";
const manila = (options: Intl.DateTimeFormatOptions) =>
  new Date().toLocaleString("en-PH", { timeZone: "Asia/Manila", ...options });
const sidebar = (page: Page, name: string) =>
  page.locator(".sidebar").getByRole("button", { name, exact: true });
const heading = (page: Page) => page.locator(".calendar-toolbar h2");
const chip = (page: Page, title: string) =>
  page.locator(".calendar-event").filter({ hasText: title }).first();
const toast = (page: Page) => page.locator(".toast").last();

type FeedItem = { id: string; source: string; title: string };

async function feed(request: APIRequestContext) {
  const from = new Date(Date.now() - 30 * 86400000).toISOString();
  const to = new Date(Date.now() + 60 * 86400000).toISOString();
  const response = await request.get(`/api/calendar?${new URLSearchParams({ from, to })}`);
  expect(response.status()).toBe(200);
  return (await response.json()).items as FeedItem[];
}

/** Deletes every personal event whose title contains `marker`. */
async function removeEvents(request: APIRequestContext, marker: string) {
  for (const item of await feed(request))
    if (item.source === "personal" && item.title.includes(marker))
      await request.delete(`/api/calendar/events/${item.id}`, { headers });
}

test("calendar: month view, deadlines, view switching, personal events, roles", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(300000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Cal");
  const marker = `Cal ${fx.run}`;
  const deadline = `${marker} DEADLINE`;
  const eventTitle = `${marker} Study session`;
  const renamed = `${marker} Revised session`;
  let student: Page | undefined;
  try {
    // Activities are created by the course instructor; administrators get 403 here.
    const teacher = await fx.open(fx.instructor);
    await createActivity(teacher.request, fx.course.id, {
      title: deadline,
      due_date: new Date(Date.now() + 3600000).toISOString(),
    });
    student = await fx.open(fx.student);

    // Opens on the current Manila month; the deadline is listed and opens its course.
    await sidebar(student, "Academic Calendar").click();
    await expect(
      student.getByRole("heading", { name: "Academic Calendar", level: 1 }),
    ).toBeVisible();
    const currentMonth = manila({ month: "long", year: "numeric" });
    await expect(heading(student)).toHaveText(currentMonth);
    await expect(chip(student, deadline)).toBeVisible();
    await expect(chip(student, deadline)).toContainText(fx.course.code);
    await chip(student, deadline).click();
    await expect(student.getByText(fx.course.name).first()).toBeVisible();
    await sidebar(student, "Academic Calendar").click();
    await expect(heading(student)).toHaveText(currentMonth);

    // Navigation and views.
    await student.getByRole("button", { name: "Next", exact: true }).click();
    await expect(heading(student)).not.toHaveText(currentMonth);
    await student.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(heading(student)).toHaveText(currentMonth);
    await student.getByRole("button", { name: "Next", exact: true }).click();
    await student.getByRole("button", { name: "Today", exact: true }).click();
    await expect(heading(student)).toHaveText(currentMonth);
    await student.getByRole("button", { name: "Week", exact: true }).click();
    await expect(student.getByRole("button", { name: "Week", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(heading(student)).toContainText("–");
    await student.getByRole("button", { name: "Agenda", exact: true }).click();
    await expect(student.getByRole("button", { name: "Agenda", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(heading(student)).toHaveText(currentMonth);
    await expect(student.locator(".calendar-agenda").getByText(deadline)).toBeVisible();
    await student.getByRole("button", { name: "Month", exact: true }).click();
    await expect(student.locator(".calendar-grid")).toBeVisible();

    // Add a study event; it survives a reload.
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
    await student.getByRole("button", { name: "Add study event" }).click();
    await student.getByLabel("Event title").fill(eventTitle);
    await student.getByLabel("Starts", { exact: true }).fill(`${today}T09:00`);
    await student.getByLabel("Ends", { exact: true }).fill(`${today}T10:30`);
    await student.getByLabel("Event type").selectOption("reminder");
    await student.getByLabel("Course", { exact: true }).selectOption(fx.course.id);
    await student.getByLabel("Notes", { exact: true }).fill("Review chapter 1");
    await student.getByRole("button", { name: "Save event" }).click();
    await expect(toast(student)).toContainText("Event added.");
    await expect(chip(student, eventTitle)).toBeVisible();
    await student.reload();
    await sidebar(student, "Academic Calendar").click();
    await expect(chip(student, eventTitle)).toBeVisible();

    // Edit it.
    await chip(student, eventTitle).click();
    await expect(student.getByRole("heading", { name: "Edit event" })).toBeVisible();
    await expect(student.getByLabel("Notes", { exact: true })).toHaveValue("Review chapter 1");
    await student.getByLabel("Event title").fill(renamed);
    await student.getByRole("button", { name: "Save event" }).click();
    await expect(toast(student)).toContainText("Event updated.");
    await expect(chip(student, renamed)).toBeVisible();
    await expect(chip(student, eventTitle)).toHaveCount(0);

    // Delete it (confirm dialog).
    await chip(student, renamed).click();
    student.once("dialog", (dialog) => void dialog.accept());
    await student.getByRole("button", { name: "Delete event" }).click();
    await expect(toast(student)).toContainText("Event deleted.");
    await expect(chip(student, renamed)).toHaveCount(0);
    await student.reload();
    await sidebar(student, "Academic Calendar").click();
    await expect(heading(student)).toHaveText(currentMonth);
    await expect(chip(student, renamed)).toHaveCount(0);

    // API rules.
    const created = await student.request.post("/api/calendar/events", {
      headers,
      data: { title: `${marker} Owned`, starts_at: new Date(Date.now() + 86400000).toISOString() },
    });
    expect(created.status()).toBe(201);
    const eventId = (await created.json()).id as string;

    const peer = await fx.open(fx.peer);
    const patched = await peer.request.patch(`/api/calendar/events/${eventId}`, {
      headers,
      data: { title: "Hijacked" },
    });
    expect(patched.status()).toBe(404);
    const deleted = await peer.request.delete(`/api/calendar/events/${eventId}`, { headers });
    expect(deleted.status()).toBe(404);
    const foreign = await peer.request.post("/api/calendar/events", {
      headers,
      data: {
        title: `${marker} Foreign`,
        starts_at: new Date(Date.now() + 86400000).toISOString(),
        course_id: fx.course.id,
      },
    });
    expect(foreign.status()).toBe(404);
    expect((await feed(student.request)).some((item) => item.id === eventId)).toBe(true);

    const extra = await student.request.post("/api/calendar/events", {
      headers,
      data: { title: `${marker} Extra`, starts_at: new Date().toISOString(), owner_id: fx.peer.id },
    });
    expect(extra.status()).toBe(400);
    const naive = await student.request.post("/api/calendar/events", {
      headers,
      data: { title: `${marker} Naive`, starts_at: "2026-11-05T09:00" },
    });
    expect(naive.status()).toBe(400);

    const adminFeed = await fx.api.get(
      `/api/calendar?${new URLSearchParams({
        from: new Date().toISOString(),
        to: new Date(Date.now() + 86400000).toISOString(),
      })}`,
    );
    expect(adminFeed.status()).toBe(403);

    // The instructor sees the course deadline.
    await teacher.reload();
    await sidebar(teacher, "Calendar").click();
    await expect(heading(teacher)).toHaveText(currentMonth);
    await expect(chip(teacher, deadline)).toBeVisible();
  } finally {
    if (student) await removeEvents(student.request, marker).catch(() => undefined);
    await fx.cleanup();
  }
});

test("settings: profile name, password change, theme", async ({ browser }, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(300000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Set");
  const newName = `Set Renamed ${fx.run}`;
  const newPassword = `New-${fx.password}-xyz`;
  try {
    const page = await fx.open(fx.student);
    const other = await fx.open(fx.student); // a second signed-in session
    await sidebar(page, "Settings").click();
    await expect(page.getByRole("heading", { name: "Account settings", level: 1 })).toBeVisible();

    // Profile.
    await page.getByLabel("Full name").fill(newName);
    await page.getByRole("button", { name: "Save profile" }).click();
    await expect(toast(page)).toContainText("Profile saved.");
    await expect(page.locator(".sidebar-profile strong")).toHaveText(newName);
    await page.reload();
    await expect(page.locator(".sidebar-profile strong")).toHaveText(newName);

    // Theme.
    await sidebar(page, "Settings").click();
    await page.getByRole("radio", { name: "Dark" }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("radio", { name: "Light" }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Password: wrong current password is refused.
    await page.getByLabel("Current password").fill("definitely-wrong-password");
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password").fill(newPassword);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("region", { name: "Password" }).getByRole("alert")).toContainText(
      "current password",
    );
    expect((await other.request.get("/api/auth/session")).status()).toBe(200);

    // Correct current password.
    await page.getByLabel("Current password").fill(fx.password);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(toast(page)).toContainText("Password changed.");
    expect((await page.request.get("/api/auth/session")).status()).toBe(200);
    expect((await other.request.get("/api/auth/session")).status()).toBe(401);

    // The new password signs in.
    const fresh = await browser.newContext({ baseURL: info.project.use.baseURL! });
    try {
      const login = await fresh.newPage();
      await signIn(login, fx.student.email, newPassword);
      await expect(login.locator(".app-shell")).toBeVisible();
      await expect(login.locator(".sidebar-profile strong")).toHaveText(newName);
    } finally {
      await fresh.close();
    }
  } finally {
    await fx.cleanup();
  }
});
