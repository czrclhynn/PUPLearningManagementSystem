import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createActivity, createFixture, headers, live } from "./live-helpers";

const skipReason = "Requires a running LMS and Supabase.";
const sidebar = (page: Page, name: string) =>
  page.locator(".sidebar").getByRole("button", { name, exact: true });
const toast = (page: Page) => page.locator(".toast").last();

type Note = { id: string; title: string };
type Task = { id: string; title: string };
type Thread = { id: string; title: string };

async function open(page: Page, label: string, heading: string) {
  await sidebar(page, label).click();
  await expect(page.getByRole("heading", { name: heading, level: 1, exact: true })).toBeVisible();
}

// Notes ---------------------------------------------------------------------------------------
const openNotes = (page: Page) => open(page, "My Notes", "My Notes & Bookmarks");
const noteCard = (page: Page, title: string) =>
  page
    .locator("article.note-card")
    .filter({ has: page.getByRole("heading", { name: title, level: 2, exact: true }) });

async function noteId(request: APIRequestContext, title: string) {
  const response = await request.get("/api/notes");
  expect(response.status()).toBe(200);
  const notes: Note[] = (await response.json()).notes;
  return notes.find((note) => note.title === title)?.id;
}

// Planner -------------------------------------------------------------------------------------
const openPlanner = async (page: Page) => {
  await open(page, "Study Planner", "Study Planner");
  await expect(page.getByRole("heading", { name: "New study task" })).toBeVisible(); // feed loaded
};
const taskRow = (page: Page, title: string) =>
  page.locator(".task-panel .task-row").filter({ has: page.getByText(title, { exact: true }) });
const taskTitles = (page: Page) => page.locator(".task-panel .task-row strong");
const filterTasks = (page: Page, name: "Open" | "Done" | "All") =>
  page.locator(".filter-bar").getByRole("button", { name, exact: true }).click();

async function addTask(page: Page, title: string, extra?: { due?: string; course?: string }) {
  await page.getByLabel("Task", { exact: true }).fill(title);
  if (extra?.due) await page.getByLabel("Due date", { exact: true }).fill(extra.due);
  if (extra?.course) await page.getByLabel("Course", { exact: true }).selectOption(extra.course);
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(toast(page)).toContainText("Task added.");
  await expect(taskRow(page, title)).toBeVisible();
}

async function tasksOf(request: APIRequestContext): Promise<Task[]> {
  const response = await request.get("/api/planner");
  expect(response.status()).toBe(200);
  return (await response.json()).tasks;
}

// Discussions ---------------------------------------------------------------------------------
const openDiscussions = async (page: Page) => {
  await open(page, "Class Discussions", "Class Discussions");
  await expect(page.getByRole("button", { name: /New thread/ })).toBeEnabled(); // courses loaded
};
const threadCard = (page: Page, title: string) =>
  page
    .locator("article.discussion-card")
    .filter({ has: page.getByRole("heading", { name: title, level: 2, exact: true }) });
const threadArticle = (page: Page) =>
  page.locator("article.discussion-card").filter({ has: page.getByRole("heading", { level: 1 }) });
const replyCard = (page: Page, text: string) =>
  page.locator("article.discussion-card").filter({ hasText: text });

async function viewThread(page: Page, title: string) {
  await threadCard(page, title).getByRole("button", { name: "View thread" }).click();
  await expect(page.getByRole("heading", { name: title, level: 1, exact: true })).toBeVisible();
}

async function threadId(request: APIRequestContext, courseId: string, title: string) {
  const response = await request.get(`/api/discussions?courseId=${courseId}&includeInactive=true`);
  expect(response.status()).toBe(200);
  const threads: Thread[] = (await response.json()).threads;
  return threads.find((thread) => thread.title === title)?.id;
}

test("collaboration: notes, planner and discussions end to end", async ({ browser }, info) => {
  test.skip(!live || info.project.name !== "desktop", skipReason);
  test.setTimeout(480000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Collab");
  const noteIds: { request: APIRequestContext; id: string }[] = [];
  const taskIds: { request: APIRequestContext; id: string }[] = [];
  try {
    const teacher = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const peer = await fx.open(fx.peer); // Not enrolled in the course.

    // Instructor sidebar.
    for (const name of ["Class Discussions", "Study Planner", "My Notes"])
      await expect(sidebar(teacher, name)).toBeVisible();

    // ---- Notes ---------------------------------------------------------------------------
    const noteTitle = `Zeta note ${fx.run}`;
    const needle = `needle-${fx.run}`;
    const plainTitle = `Omega note ${fx.run}`;
    await openNotes(student);
    await student.getByRole("button", { name: "New note" }).click();
    await student.getByLabel("Note title", { exact: true }).fill(noteTitle);
    await student.getByLabel("Course", { exact: true }).selectOption(fx.course.id);
    await student.getByLabel("Note body", { exact: true }).fill(`Body with ${needle}`);
    await student.getByRole("button", { name: "Save note" }).click();
    await expect(toast(student)).toContainText("Note created.");
    await expect(noteCard(student, noteTitle)).toBeVisible();
    await expect(noteCard(student, noteTitle)).toContainText(fx.course.code);
    const noteA = await noteId(student.request, noteTitle);
    expect(noteA, "the note should exist").toBeTruthy();
    noteIds.push({ request: student.request, id: noteA! });

    // A second note with no course, to exercise the filters.
    await student.getByRole("button", { name: "New note" }).click();
    await student.getByLabel("Note title", { exact: true }).fill(plainTitle);
    await student.getByLabel("Note body", { exact: true }).fill("Nothing special here.");
    await student.getByRole("button", { name: "Save note" }).click();
    // The first "Note created." toast may still be showing, so wait for the new card itself.
    await expect(noteCard(student, plainTitle)).toBeVisible();
    const noteB = await noteId(student.request, plainTitle);
    expect(noteB).toBeTruthy();
    noteIds.push({ request: student.request, id: noteB! });

    // Persistence across a reload.
    await student.reload();
    await openNotes(student);
    await expect(noteCard(student, noteTitle)).toBeVisible();
    await expect(noteCard(student, plainTitle)).toBeVisible();

    // Search matches the body and hides the other note; a miss shows the empty state.
    await student.getByLabel("Search notes").fill(needle);
    await expect(noteCard(student, plainTitle)).toHaveCount(0);
    await expect(noteCard(student, noteTitle)).toBeVisible();
    await student.getByLabel("Search notes").fill(`nomatch-${fx.run}`);
    await expect(student.getByText("No notes match these filters.")).toBeVisible();
    await student.getByLabel("Search notes").fill("");
    await expect(noteCard(student, plainTitle)).toBeVisible();

    // Bookmark toggle and the Bookmarked filter.
    await noteCard(student, noteTitle).getByRole("button", { name: "Bookmark note" }).click();
    await expect(toast(student)).toContainText("Note bookmarked.");
    await expect(
      noteCard(student, noteTitle).getByRole("button", { name: "Remove bookmark" }),
    ).toBeVisible();
    await student.getByRole("button", { name: "Bookmarked", exact: true }).click();
    await expect(noteCard(student, noteTitle)).toBeVisible();
    await expect(noteCard(student, plainTitle)).toHaveCount(0);
    await student.getByRole("button", { name: "Bookmarked", exact: true }).click();
    await noteCard(student, noteTitle).getByRole("button", { name: "Remove bookmark" }).click();
    await expect(toast(student)).toContainText("Bookmark removed.");
    await expect(
      noteCard(student, noteTitle).getByRole("button", { name: "Bookmark note" }),
    ).toBeVisible();

    // Course filter.
    const subjects = student.locator(".subjects-panel");
    await subjects.getByRole("button", { name: fx.course.code, exact: true }).click();
    await expect(noteCard(student, noteTitle)).toBeVisible();
    await expect(noteCard(student, plainTitle)).toHaveCount(0);
    await subjects.getByRole("button", { name: "No course", exact: true }).click();
    await expect(noteCard(student, plainTitle)).toBeVisible();
    await expect(noteCard(student, noteTitle)).toHaveCount(0);
    await subjects.getByRole("button", { name: "All notes", exact: true }).click();
    await expect(noteCard(student, noteTitle)).toBeVisible();

    // Another student cannot see or change the note.
    const peerNotes: Note[] = (await (await peer.request.get("/api/notes")).json()).notes;
    expect(peerNotes.some((note) => note.id === noteA)).toBe(false);
    expect(
      (
        await peer.request.patch(`/api/notes/${noteA}`, { headers, data: { title: "hijack" } })
      ).status(),
    ).toBe(404);
    expect((await peer.request.delete(`/api/notes/${noteA}`, { headers })).status()).toBe(404);
    expect(await noteId(student.request, noteTitle), "the note survives").toBe(noteA);

    // Edit.
    const renamed = `Zeta renamed ${fx.run}`;
    await noteCard(student, noteTitle)
      .getByRole("button", { name: `Edit ${noteTitle}` })
      .click();
    await student.getByLabel("Note title", { exact: true }).fill(renamed);
    await student.getByRole("button", { name: "Save note" }).click();
    await expect(toast(student)).toContainText("Note saved.");
    await expect(noteCard(student, renamed)).toBeVisible();
    await expect(noteCard(student, noteTitle)).toHaveCount(0);

    // Delete (confirm accepted).
    await noteCard(student, renamed)
      .getByRole("button", { name: `Edit ${renamed}` })
      .click();
    student.once("dialog", (dialog) => void dialog.accept());
    await student.getByRole("button", { name: "Delete note" }).click();
    await expect(toast(student)).toContainText("Note deleted.");
    await expect(noteCard(student, renamed)).toHaveCount(0);
    expect(await noteId(student.request, renamed)).toBeUndefined();

    // ---- Planner -------------------------------------------------------------------------
    const activityTitle = `Collab activity ${fx.run}`;
    await createActivity(teacher.request, fx.course.id, { title: activityTitle });
    const alpha = `Alpha task ${fx.run}`;
    const bravo = `Bravo task ${fx.run}`;
    const charlie = `Charlie task ${fx.run}`;
    await openPlanner(student);
    await addTask(student, alpha, { due: "2030-01-15", course: fx.course.id });
    await expect(taskRow(student, alpha)).toContainText(fx.course.code);
    await expect(taskRow(student, alpha)).toContainText("Jan 15, 2030");
    await addTask(student, bravo);
    await addTask(student, charlie);
    await expect(taskTitles(student)).toHaveText([alpha, bravo, charlie]);
    await expect(student.getByText("0 / 3")).toBeVisible();

    // Mark one done: it leaves Open and appears under Done.
    await student.getByRole("checkbox", { name: `Mark ${bravo} done`, exact: true }).click();
    await expect(toast(student)).toContainText("Task completed.");
    await expect(taskRow(student, bravo)).toHaveCount(0);
    await filterTasks(student, "Done");
    await expect(taskTitles(student)).toHaveText([bravo]);
    await filterTasks(student, "Open");
    await expect(taskTitles(student)).toHaveText([alpha, charlie]);

    // Reorder with the arrow buttons and keep the order after a reload.
    await student.getByRole("button", { name: `Move ${charlie} up`, exact: true }).click();
    await expect(toast(student)).toContainText("Task order saved.");
    await expect(taskTitles(student)).toHaveText([charlie, alpha]);
    await student.reload();
    await openPlanner(student);
    await expect(taskTitles(student)).toHaveText([charlie, alpha]);
    await student.getByRole("button", { name: `Move ${charlie} down`, exact: true }).click();
    await expect(toast(student)).toContainText("Task order saved.");
    await expect(taskTitles(student)).toHaveText([alpha, charlie]);
    await student.reload();
    await openPlanner(student);
    await expect(taskTitles(student)).toHaveText([alpha, charlie]);
    await expect(
      student.getByRole("button", { name: `Move ${alpha} up`, exact: true }),
    ).toBeDisabled();

    // The done task persists under Done after the reload.
    await filterTasks(student, "Done");
    await expect(taskRow(student, bravo)).toBeVisible();
    await filterTasks(student, "Open");

    // Upcoming deadlines include the fixture activity.
    await expect(student.locator(".weekly-plan")).toContainText(activityTitle);
    await expect(student.locator(".weekly-plan")).toContainText(fx.course.code);

    // Delete one task (confirm accepted).
    student.once("dialog", (dialog) => void dialog.accept());
    await student.getByRole("button", { name: `Delete ${charlie}`, exact: true }).click();
    await expect(toast(student)).toContainText("Task deleted.");
    await expect(taskRow(student, charlie)).toHaveCount(0);

    const mine = await tasksOf(student.request);
    for (const task of mine) taskIds.push({ request: student.request, id: task.id });
    const alphaId = mine.find((task) => task.title === alpha)?.id;
    expect(alphaId).toBeTruthy();
    expect(mine.some((task) => task.title === charlie)).toBe(false);

    // Another student cannot touch the tasks, and cannot reorder with someone else's id.
    expect(
      (
        await peer.request.patch(`/api/planner/${alphaId}`, { headers, data: { done: true } })
      ).status(),
    ).toBe(404);
    expect((await peer.request.delete(`/api/planner/${alphaId}`, { headers })).status()).toBe(404);
    const peerTask = await peer.request.post("/api/planner", {
      headers,
      data: { title: `Peer task ${fx.run}` },
    });
    expect(peerTask.status()).toBe(201);
    taskIds.push({ request: peer.request, id: (await peerTask.json()).id });
    expect(
      (
        await peer.request.put("/api/planner/order", { headers, data: { ids: [alphaId] } })
      ).status(),
      "a same-length list holding another user's id",
    ).toBe(400);
    expect(
      (
        await student.request.put("/api/planner/order", { headers, data: { ids: [alphaId] } })
      ).status(),
      "the student's own list is now incomplete",
    ).toBe(400); // bravo is still owned, so a one-id list is a mismatch
    expect((await tasksOf(student.request)).some((task) => task.id === alphaId)).toBe(true);

    // ---- Discussions ---------------------------------------------------------------------
    const title = `Thread topic ${fx.run}`;
    const body = `Opening message ${fx.run}`;
    const teacherReply = `Teacher answer ${fx.run}`;
    const learnerReply = `Learner follow-up ${fx.run}`;
    await openDiscussions(student);
    await student.getByRole("button", { name: /New thread/ }).click();
    await student.getByLabel("Course", { exact: true }).selectOption(fx.course.id);
    await student.getByLabel("Thread title", { exact: true }).fill(title);
    await student.getByLabel("Message", { exact: true }).fill(body);
    await student.getByRole("button", { name: "Post thread" }).click();
    await expect(toast(student)).toContainText("Thread posted.");
    await expect(threadCard(student, title)).toBeVisible();

    // The instructor sees it and replies.
    await openDiscussions(teacher);
    await expect(threadCard(teacher, title)).toBeVisible();
    await viewThread(teacher, title);
    await teacher.getByLabel("Your reply").fill(teacherReply);
    await teacher.getByRole("button", { name: "Post reply" }).click();
    await expect(toast(teacher)).toContainText("Reply posted.");
    await expect(replyCard(teacher, teacherReply)).toBeVisible();

    // The student sees the reply and answers back.
    await student.reload();
    await openDiscussions(student);
    await expect(threadCard(student, title)).toContainText("1 reply");
    await viewThread(student, title);
    await expect(replyCard(student, teacherReply)).toBeVisible();
    await expect(replyCard(student, teacherReply)).toContainText("Instructor");
    await student.getByLabel("Your reply").fill(learnerReply);
    await student.getByRole("button", { name: "Post reply" }).click();
    await expect(toast(student)).toContainText("Reply posted.");
    await expect(replyCard(student, learnerReply)).toBeVisible();

    // The instructor pins and locks the thread.
    await teacher.reload();
    await openDiscussions(teacher);
    await viewThread(teacher, title);
    await expect(replyCard(teacher, learnerReply)).toBeVisible();
    await threadArticle(teacher).getByRole("button", { name: "Pin", exact: true }).click();
    await expect(toast(teacher)).toContainText("Thread pinned.");
    await threadArticle(teacher).getByRole("button", { name: "Lock", exact: true }).click();
    await expect(toast(teacher)).toContainText("Thread locked.");
    await expect(threadArticle(teacher)).toContainText("PINNED");
    await expect(threadArticle(teacher)).toContainText("LOCKED");

    // The student sees a locked thread with no reply box.
    await student.reload();
    await openDiscussions(student);
    await expect(threadCard(student, title)).toContainText("PINNED");
    await expect(threadCard(student, title)).toContainText("LOCKED");
    await viewThread(student, title);
    await expect(student.getByText("This thread is locked.", { exact: true })).toBeVisible();
    await expect(student.getByLabel("Your reply")).toHaveCount(0);
    await expect(student.getByRole("button", { name: "Post reply" })).toHaveCount(0);

    const id = await threadId(student.request, fx.course.id, title);
    expect(id, "the thread should exist").toBeTruthy();
    const locked = await student.request.post(`/api/discussions/${id}/replies`, {
      headers,
      data: { body: `Sneaky reply ${fx.run}` },
    });
    expect(locked.status()).toBe(403);
    expect(await locked.json()).toEqual({ error: "This thread is locked." });

    // The instructor hides the student's reply; the student no longer sees it.
    await replyCard(teacher, learnerReply)
      .getByRole("button", { name: "Hide", exact: true })
      .click();
    await expect(toast(teacher)).toContainText("Reply hidden.");
    await expect(replyCard(teacher, learnerReply)).toContainText("Hidden");
    await expect(
      replyCard(teacher, learnerReply).getByRole("button", { name: "Unhide", exact: true }),
    ).toBeVisible();
    await student.reload();
    await openDiscussions(student);
    await viewThread(student, title);
    await expect(replyCard(student, teacherReply)).toBeVisible();
    await expect(replyCard(student, learnerReply)).toHaveCount(0);
    await expect(student.getByRole("heading", { name: "1 reply", level: 2 })).toBeVisible();

    // Visibility rules for people outside the course, and for administrators.
    const peerList = await peer.request.get(`/api/discussions?courseId=${fx.course.id}`);
    expect(peerList.status()).toBe(200);
    expect((await peerList.json()).threads).toEqual([]);
    expect((await peer.request.get(`/api/discussions/${id}`)).status()).toBe(404);
    const peerPost = await peer.request.post("/api/discussions", {
      headers,
      data: { course_id: fx.course.id, title: `Peer thread ${fx.run}`, body: "Not enrolled." },
    });
    expect(peerPost.status()).toBe(404);
    const adminList = await fx.api.get(`/api/discussions?courseId=${fx.course.id}`);
    expect(adminList.status()).toBe(200);
    expect(((await adminList.json()).threads as Thread[]).some((t) => t.id === id)).toBe(true);
    const adminPost = await fx.api.post("/api/discussions", {
      headers,
      data: { course_id: fx.course.id, title: `Admin thread ${fx.run}`, body: "Read only." },
    });
    expect(adminPost.status()).toBe(403);

    // The instructor unlocks; the student deletes their own thread.
    await threadArticle(teacher).getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(toast(teacher)).toContainText("Thread unlocked.");
    await student.reload();
    await openDiscussions(student);
    await viewThread(student, title);
    student.once("dialog", (dialog) => void dialog.accept());
    await threadArticle(student).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(toast(student)).toContainText("Thread deleted.");
    await student.getByRole("button", { name: "Back to discussions" }).click();
    await expect(
      student.getByRole("heading", { name: "Class Discussions", level: 1 }),
    ).toBeVisible();
    await expect(threadCard(student, title)).toHaveCount(0);

    // The instructor can still find it under Show hidden.
    await teacher.reload();
    await openDiscussions(teacher);
    await expect(threadCard(teacher, title)).toHaveCount(0);
    await teacher.getByRole("button", { name: "Show hidden", exact: true }).click();
    await expect(threadCard(teacher, title)).toBeVisible();
    await expect(threadCard(teacher, title)).toContainText("Hidden");
  } finally {
    // Notes and tasks are private to their owner, so each is removed with its owner's session.
    for (const note of noteIds)
      await note.request.delete(`/api/notes/${note.id}`, { headers }).catch(() => undefined);
    for (const task of taskIds)
      await task.request.delete(`/api/planner/${task.id}`, { headers }).catch(() => undefined);
    await fx.cleanup();
  }
});
