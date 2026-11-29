import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createFixture, headers, live } from "./live-helpers";

type Row = { id: string; title: string };

const skipReason = "Requires a running LMS and Supabase.";
const bell = (page: Page) => page.getByRole("button", { name: /^Notifications, \d+ unread$/ });
const sidebar = (page: Page, name: string) =>
  page.locator(".sidebar").getByRole("button", { name, exact: true });
const article = (page: Page, title: string) =>
  page.locator("article").filter({ has: page.getByRole("heading", { name: title, level: 2 }) });

async function unread(page: Page) {
  const label = (await bell(page).getAttribute("aria-label")) ?? "";
  return Number(/(\d+) unread/.exec(label)?.[1]);
}

async function openAnnouncements(page: Page) {
  await sidebar(page, "Announcements").click();
  await expect(page.getByRole("heading", { name: "Announcements", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Announcement summary" })).toBeVisible(); // feed loaded
}

async function idOf(request: APIRequestContext, title: string) {
  const response = await request.get("/api/announcements?includeInactive=true");
  expect(response.status()).toBe(200);
  const rows: Row[] = (await response.json()).announcements;
  const row = rows.find((item) => item.title === title);
  expect(row, `announcement "${title}" should exist`).toBeTruthy();
  return row!.id;
}

async function compose(page: Page, course: string, title: string, message: string, pin = false) {
  await page.getByLabel("Course", { exact: true }).selectOption(course);
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Message", { exact: true }).fill(message);
  if (pin) await page.getByLabel("Pin to top").check();
  await page.getByRole("button", { name: "Post announcement" }).click();
  await expect(page.locator(".toast").last()).toContainText("Announcement posted.");
}

test("announcements: posting, visibility, bell, edit/deactivate, roles", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(300000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Ann");
  const created: string[] = [];
  try {
    // A second instructor who owns no course, to prove ownership checks.
    const outsider = {
      name: `Ann Outsider ${fx.run}`,
      email: `e2e-ann-outsider-${fx.run}@example.test`,
    };
    const made = await fx.api.post("/api/admin/accounts", {
      headers,
      data: { ...outsider, role: "Instructor", status: "Active", password: fx.password },
    });
    expect(made.status()).toBe(201);

    const teacher = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const peer = await fx.open(fx.peer); // Not enrolled in the course.
    const other = await fx.open({ ...outsider, id: (await made.json()).id });

    // Instructor sidebar.
    for (const name of ["Dashboard", "My Courses", "Announcements", "Calendar"])
      await expect(sidebar(teacher, name)).toBeVisible();
    // Gradebook shipped in Phase 3, so the link is now real.
    await expect(sidebar(teacher, "Gradebook")).toBeVisible();

    // Instructor posts a pinned course announcement through the composer.
    const title = `Ann course ${fx.run}`;
    await openAnnouncements(teacher);
    await compose(teacher, fx.course.id, title, "Bring your laptops to class.", true);
    const post = article(teacher, title);
    await expect(post).toBeVisible();
    await expect(post).toContainText("Pinned");
    await expect(post).toContainText(fx.course.code);
    const courseId = await idOf(teacher.request, title);
    created.push(courseId);

    // Enrolled student sees it and has an unread bell; the non-enrolled student does not.
    await student.reload();
    await expect.poll(() => unread(student)).toBeGreaterThan(0);
    // The bell now opens the notifications panel; go to Announcements via the sidebar.
    await openAnnouncements(student);
    await expect(article(student, title)).toBeVisible();
    await expect(article(student, title).getByRole("button", { name: "Edit" })).toHaveCount(0);

    await openAnnouncements(peer);
    await expect(article(peer, title)).toHaveCount(0);
    const peerFeed: Row[] = (await (await peer.request.get("/api/announcements")).json())
      .announcements;
    expect(peerFeed.some((item) => item.id === courseId)).toBe(false);
    expect(
      (await peer.request.post(`/api/announcements/${courseId}/read`, { headers })).status(),
    ).toBe(404);

    // Expanding marks one read; "Mark all as read" clears the rest.
    const before = await unread(student);
    await article(student, title).getByRole("button", { name: "View details" }).click();
    await expect(bell(student)).toHaveAttribute(
      "aria-label",
      `Notifications, ${before - 1} unread`,
    );
    const second = `Ann second ${fx.run}`;
    const secondResponse = await teacher.request.post("/api/announcements", {
      headers,
      data: { course_id: fx.course.id, title: second, body: "Second notice." },
    });
    expect(secondResponse.status()).toBe(201);
    created.push((await secondResponse.json()).id);
    await student.reload();
    await expect.poll(() => unread(student)).toBeGreaterThan(0);
    await student.getByRole("button", { name: "Mark all as read" }).click();
    await expect(student.locator(".toast").last()).toContainText("All marked as read.");
    await expect(bell(student)).toHaveAttribute("aria-label", "Notifications, 0 unread");
    await expect(student.getByRole("button", { name: "Mark all as read" })).toBeDisabled();

    // Administrator posts a university-wide announcement; instructors cannot.
    const global = `Ann global ${fx.run}`;
    await openAnnouncements(fx.admin);
    await compose(fx.admin, "global", global, "Classes are suspended on Friday.");
    const globalId = await idOf(fx.api, global);
    created.push(globalId);
    await student.reload();
    // The bell now opens the notifications panel; go to Announcements via the sidebar.
    await openAnnouncements(student);
    await expect(article(student, global)).toBeVisible();
    await expect(article(student, global)).toContainText("University-wide");
    await peer.reload();
    await openAnnouncements(peer);
    await expect(article(peer, global)).toBeVisible(); // University-wide reaches everyone.
    await teacher.reload();
    await openAnnouncements(teacher);
    await expect(
      teacher
        .getByLabel("Course", { exact: true })
        .locator("option", { hasText: "University-wide" }),
    ).toHaveCount(0);
    await expect(article(teacher, global)).toBeVisible();
    await expect(article(teacher, global).getByRole("button", { name: "Edit" })).toHaveCount(0);

    // Instructor edits, then deactivates (confirm dialog accepted).
    const renamed = `${title} (updated)`;
    await article(teacher, title).getByRole("button", { name: "Edit" }).click();
    await teacher.getByLabel("Edit announcement heading").fill(renamed);
    await teacher.getByRole("button", { name: "Save changes" }).click();
    await expect(teacher.locator(".toast").last()).toContainText("Announcement updated.");
    await expect(article(teacher, renamed)).toBeVisible();

    teacher.once("dialog", (dialog) => void dialog.accept());
    await article(teacher, renamed).getByRole("button", { name: "Deactivate" }).click();
    await expect(teacher.locator(".toast").last()).toContainText("Announcement deactivated.");
    await expect(article(teacher, renamed)).toHaveCount(0);

    await student.reload();
    await expect(sidebar(student, "Announcements")).toBeVisible();
    await openAnnouncements(student);
    await expect(article(student, global)).toBeVisible();
    await expect(article(student, renamed)).toHaveCount(0);
    await expect(article(student, title)).toHaveCount(0);

    await teacher.getByRole("button", { name: "Show inactive" }).click();
    await expect(article(teacher, renamed)).toBeVisible();
    await expect(article(teacher, renamed)).toContainText("Inactive");
    await expect(
      article(teacher, renamed).getByRole("button", { name: "Reactivate" }),
    ).toBeVisible();

    // API-level role and validation checks.
    const body = { course_id: fx.course.id, title: `Ann api ${fx.run}`, body: "API check." };
    expect(
      (await student.request.post("/api/announcements", { headers, data: body })).status(),
    ).toBe(403);
    expect(
      (await teacher.request.post("/api/announcements", { data: body })).status(),
      "writes need X-LMS-Request",
    ).toBe(403);
    expect(
      (
        await teacher.request.post("/api/announcements", {
          headers,
          data: { ...body, course_id: null },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await teacher.request.post("/api/announcements", {
          headers,
          data: { ...body, course_id: "not-a-uuid" },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await other.request.post("/api/announcements", {
          headers,
          data: { ...body, course_id: fx.course.id },
        })
      ).status(),
      "an instructor cannot post to a course they do not teach",
    ).toBe(404);
    expect([403, 404]).toContain(
      (
        await other.request.patch(`/api/announcements/${courseId}`, {
          headers,
          data: { pinned: false },
        })
      ).status(),
    );
    expect(
      (
        await student.request.patch(`/api/announcements/${courseId}`, {
          headers,
          data: { pinned: false },
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await teacher.request.patch(`/api/announcements/${globalId}`, {
          headers,
          data: { pinned: true },
        })
      ).status(),
      "an instructor cannot edit an administrator's announcement",
    ).toBe(403);
  } finally {
    for (const id of created)
      await fx.api
        .patch(`/api/announcements/${id}`, { headers, data: { status: "Inactive" } })
        .catch(() => undefined);
    await fx.cleanup();
  }
});

test("announcements: an extra field in the body is rejected", async ({ browser }, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(120000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "AnnX");
  let leaked: string | undefined;
  try {
    const response = await fx.api.post("/api/announcements", {
      headers,
      data: {
        course_id: fx.course.id,
        title: `AnnX extra ${fx.run}`,
        body: "Extra field check.",
        author_id: fx.student.id,
      },
    });
    if (response.status() === 201) leaked = (await response.json()).id;
    expect(response.status()).toBe(400);
  } finally {
    if (leaked)
      await fx.api.patch(`/api/announcements/${leaked}`, { headers, data: { status: "Inactive" } });
    await fx.cleanup();
  }
});
