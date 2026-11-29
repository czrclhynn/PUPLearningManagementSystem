import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createActivity, createFixture, headers, live } from "./live-helpers";

type Book = {
  categories: { id: string; name: string; weight_percent: string }[];
  activities: { id: string; title: string }[];
  students: {
    id: string;
    course_percent: string | null;
    rounded_percent: number | null;
    grade_point: string | null;
    grades: Record<string, { score: string | null; submission_status: string | null }>;
  }[];
};

const manilaLocal = (days: number) =>
  new Date(Date.now() + days * 86400000 + 8 * 3600000).toISOString().slice(0, 16);
const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

async function readBook(request: APIRequestContext, courseId: string): Promise<Book> {
  const response = await request.get(`/api/gradebook/courses/${courseId}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function submitText(request: APIRequestContext, courseId: string, id: string, text: string) {
  const response = await request.post(`/api/learning/courses/${courseId}/activities/${id}/submit`, {
    headers,
    data: { response: text },
  });
  expect(response.status(), await response.text()).toBe(201);
}

async function openAsStudent(page: Page, title: string) {
  // Reload restores the current page; start from the dashboard so "View course" exists.
  await page.goto("/");
  await page.getByRole("button", { name: "View course" }).click();
  await page.getByRole("button", { name: "Activities", exact: true }).click();
  await page
    .locator(".learning-row")
    .filter({ has: page.getByText(title, { exact: true }) })
    .getByRole("button", { name: "Open activity" })
    .click();
}

test("gradebook: inline scores, weighted grade, offline grades, categories and CSV export", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", "Requires the live LMS and Supabase.");
  test.setTimeout(240000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Gradebook");
  try {
    const instructor = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const peer = await fx.open(fx.peer);
    const teacher = instructor.request;
    const alpha = `ALPHA ${fx.run}`;
    const beta = `=BETA ${fx.run}`; // a leading "=" must be neutralised in the CSV
    const gamma = `GAMMA ${fx.run}`;
    const alphaId = await createActivity(teacher, fx.course.id, { title: alpha });
    const betaId = await createActivity(teacher, fx.course.id, { title: beta });
    const gammaId = await createActivity(teacher, fx.course.id, { title: gamma });
    await submitText(student.request, fx.course.id, alphaId, "Alpha answer");
    await submitText(student.request, fx.course.id, betaId, "Beta answer");

    // Instructor edits one score inline; the computed grade appears.
    await instructor.getByRole("button", { name: "Gradebook", exact: true }).click();
    const cell = instructor.getByLabel(`Score for ${fx.student.name} on ${alpha}`, { exact: true });
    await expect(cell).toBeVisible({ timeout: 30000 });
    await cell.fill("45");
    await cell.press("Enter");
    await expect(instructor.getByText("Score saved.", { exact: true })).toBeVisible();
    const row = instructor.getByRole("row").filter({ hasText: fx.student.name });
    await expect(row).toContainText("90%");
    await expect(row).toContainText("1.75");

    // Only Activities has graded work, so 45/50 is the whole course: 90% -> 1.75.
    let book = await readBook(teacher, fx.course.id);
    let me = book.students.find((item) => item.id === fx.student.id)!;
    expect(me.course_percent).toBe("90.00");
    expect(me.grade_point).toBe("1.75");
    expect(me.grades[alphaId]!.score).toBe("45.00");

    // A grade without a submission (offline work) still counts.
    expect(me.grades[gammaId]).toBeUndefined();
    const offline = await teacher.put(`/api/gradebook/courses/${fx.course.id}/grades`, {
      headers,
      data: { student_id: fx.student.id, activity_id: gammaId, score: 50 },
    });
    expect(offline.status(), await offline.text()).toBe(200);
    book = await readBook(teacher, fx.course.id);
    me = book.students.find((item) => item.id === fx.student.id)!;
    expect(me.course_percent).toBe("95.00");
    expect(me.grades[gammaId]!.score).toBe("50.00");

    // Role checks.
    const gradeBody = { student_id: fx.student.id, activity_id: alphaId, score: 1 };
    const gradesUrl = `/api/gradebook/courses/${fx.course.id}/grades`;
    expect((await fx.api.put(gradesUrl, { headers, data: gradeBody })).status()).toBe(403);
    expect((await student.request.put(gradesUrl, { headers, data: gradeBody })).status()).toBe(403);
    expect((await student.request.get(`/api/gradebook/courses/${fx.course.id}`)).status()).toBe(
      403,
    );
    expect([403, 404]).toContain(
      (await peer.request.get(`/api/gradebook/courses/${fx.course.id}`)).status(),
    );
    expect((await fx.api.get(`/api/gradebook/courses/${fx.course.id}`)).status()).toBe(200);
    expect(
      (await teacher.put(gradesUrl, { headers, data: { ...gradeBody, score: 50.01 } })).status(),
    ).toBe(422);
    expect(
      (await teacher.put(gradesUrl, { headers, data: { ...gradeBody, score: 1.234 } })).status(),
    ).toBe(422);

    // Categories: 99% is refused in the UI and by the API; 50/25/25 is saved.
    await instructor.getByRole("button", { name: "Manage categories" }).click();
    const weights = instructor.getByLabel("Weight (%)", { exact: true });
    await expect(weights).toHaveCount(3);
    await weights.nth(0).fill("39");
    await expect(instructor.getByText("weights must total exactly 100%")).toBeVisible();
    await expect(instructor.getByRole("button", { name: "Save categories" })).toBeDisabled();
    const tooLow = await teacher.put(`/api/gradebook/courses/${fx.course.id}/categories`, {
      headers,
      data: {
        categories: book.categories.map((item, index) => ({
          id: item.id,
          name: item.name,
          weight_percent: [39, 30, 30][index],
        })),
      },
    });
    expect(tooLow.status()).toBe(422);
    await weights.nth(0).fill("50");
    await weights.nth(1).fill("25");
    await weights.nth(2).fill("25");
    await instructor.getByRole("button", { name: "Save categories" }).click();
    await expect(instructor.getByText("Categories saved.", { exact: true })).toBeVisible();
    book = await readBook(teacher, fx.course.id);
    expect(book.categories.map((item) => Number(item.weight_percent))).toEqual([50, 25, 25]);

    // CSV export: BOM, Student column, no emails (privacy rule), formula injection neutralised.
    const csv = await teacher.get(`/api/gradebook/courses/${fx.course.id}/export.csv`);
    expect(csv.status()).toBe(200);
    expect(csv.headers()["content-type"]).toContain("text/csv");
    expect(csv.headers()["content-disposition"]).toContain("attachment");
    const bytes = await csv.body();
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = bytes.toString("utf8").replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toContain('"Student"');
    expect(lines[0]).not.toContain('"Email"');
    expect(lines[0]).toContain(`"'=BETA ${fx.run}"`);
    expect(lines[0]).not.toContain(`"=BETA`);
    expect(lines[1]).toContain(fx.student.name);
    expect(bytes.toString("utf8")).not.toContain(fx.student.email);
    expect(
      (await peer.request.get(`/api/gradebook/courses/${fx.course.id}/export.csv`)).status(),
    ).toBe(403);
    const [download] = await Promise.all([
      instructor.waitForEvent("download"),
      instructor.getByRole("button", { name: "Export CSV" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`gradebook-${fx.course.code}.csv`);
    await expect(instructor.getByText("Gradebook exported.", { exact: true })).toBeVisible();

    // The student's own Grades page shows the course %, PUP grade and items.
    await student.getByRole("button", { name: "My Grades", exact: true }).click();
    await expect(student.getByRole("heading", { name: fx.course.name })).toBeVisible({
      timeout: 30000,
    });
    await expect(student.getByText("95%", { exact: true })).toBeVisible();
    await expect(student.getByText(/PUP grade \d\.\d\d/)).toBeVisible();
    await expect(student.getByText("Category breakdown")).toBeVisible();
    const item = (title: string) =>
      student.locator(".learning-row").filter({ has: student.getByText(title, { exact: true }) });
    await expect(item(alpha)).toContainText("45.00/50");
    await expect(item(gamma)).toContainText("50.00/50");
    await expect(item(beta)).toContainText("—/50");
  } finally {
    await fx.cleanup();
  }
});

test("return for revision: comment, one resubmission, then no second return or grading while returned", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", "Requires the live LMS and Supabase.");
  test.setTimeout(240000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Revise");
  try {
    const instructor = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const teacher = instructor.request;
    const coursePath = `/api/learning/courses/${fx.course.id}`;
    const one = `REVISE ONE ${fx.run}`;
    const two = `REVISE TWO ${fx.run}`;
    const comment = `Cite two sources ${fx.run}`;
    const oneId = await createActivity(teacher, fx.course.id, { title: one, max_points: 20 });
    const twoId = await createActivity(teacher, fx.course.id, { title: two, max_points: 20 });
    await submitText(student.request, fx.course.id, oneId, "First draft");
    await submitText(student.request, fx.course.id, twoId, "Second activity draft");

    // Instructor returns the first submission through the UI.
    await instructor.reload();
    await instructor.getByLabel("Select activity", { exact: true }).selectOption({ label: one });
    await instructor.locator("summary").filter({ hasText: fx.student.name }).click();
    await instructor.getByRole("button", { name: "Return for revision" }).click();
    await instructor.getByLabel("Revision comment").fill(comment);
    await instructor.getByLabel("Revision due").fill(manilaLocal(2));
    await instructor.getByRole("button", { name: "Send back for revision" }).click();
    await expect(instructor.getByText("Returned for revision.", { exact: true })).toBeVisible();

    // Student sees the comment and the revision form, then resubmits once.
    await openAsStudent(student, one);
    await expect(student.getByText("Returned for revision", { exact: true })).toBeVisible();
    await expect(student.getByText(comment)).toBeVisible();
    await expect(student.getByText(/Revision due/)).toBeVisible();
    await student.getByLabel("Response", { exact: true }).fill("Second draft with sources");
    student.once("dialog", (dialog) => dialog.accept());
    await student.getByRole("button", { name: "Submit revision" }).click();
    await expect(student.getByText("Response submitted.", { exact: true })).toBeVisible();
    await expect(student.getByText("Revision submitted")).toBeVisible();
    await expect(student.getByRole("button", { name: "Submit revision" })).toHaveCount(0);

    // Instructor sees the revision and the version history; no second return button.
    await instructor.reload();
    await instructor.getByLabel("Select activity", { exact: true }).selectOption({ label: one });
    await instructor.locator("summary").filter({ hasText: fx.student.name }).click();
    await expect(instructor.getByText("Second draft with sources")).toBeVisible();
    await expect(instructor.getByText("Version history")).toBeVisible();
    await expect(instructor.getByText(/Version 1/)).toBeVisible();
    await expect(instructor.getByRole("button", { name: "Return for revision" })).toHaveCount(0);

    // API: a second return is 409.
    const submissions = (await (await teacher.get(coursePath)).json()).submissions as {
      activity_id: string;
      submission_id: string;
    }[];
    const subOne = submissions.find((entry) => entry.activity_id === oneId)!.submission_id;
    const subTwo = submissions.find((entry) => entry.activity_id === twoId)!.submission_id;
    const returnBody = { comment: "Again", revision_due_at: future(2) };
    expect(
      (
        await teacher.post(`${coursePath}/activities/${oneId}/submissions/${subOne}/return`, {
          headers,
          data: returnBody,
        })
      ).status(),
    ).toBe(409);

    // Role checks and bad input on the second activity.
    const returnTwo = `${coursePath}/activities/${twoId}/submissions/${subTwo}/return`;
    expect((await student.request.post(returnTwo, { headers, data: returnBody })).status()).toBe(
      403,
    );
    expect(
      (
        await teacher.post(returnTwo, {
          headers,
          data: { ...returnBody, revision_due_at: "2030-01-01T10:00:00" },
        })
      ).status(),
    ).toBe(400);
    expect(
      (await teacher.post(returnTwo, { headers, data: { revision_due_at: future(2) } })).status(),
    ).toBe(400);
    expect(
      (
        await teacher.post(returnTwo, {
          headers,
          data: { ...returnBody, revision_due_at: future(-1) },
        })
      ).status(),
    ).toBe(422);

    // While Returned, grading is refused.
    expect((await teacher.post(returnTwo, { headers, data: returnBody })).status()).toBe(204);
    const gradeTwo = await teacher.put(
      `${coursePath}/activities/${twoId}/submissions/${subTwo}/grade`,
      { headers, data: { score: 10, feedback: "Too early" } },
    );
    expect(gradeTwo.status(), await gradeTwo.text()).toBe(409);
  } finally {
    await fx.cleanup();
  }
});

test("quiz: build, attempt, manual review, best attempt, locks and answer visibility", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", "Requires the live LMS and Supabase.");
  test.setTimeout(300000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Quiz");
  try {
    const instructor = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const peer = await fx.open(fx.peer);
    const teacher = instructor.request;
    const title = `QUIZ ${fx.run}`;
    const quizUrl = (id: string) => `/api/quizzes/${id}`;
    const quizId = await createActivity(teacher, fx.course.id, {
      title,
      kind: "quiz",
      attempts_allowed: 2,
      time_limit_minutes: 10,
      max_points: 10,
    });
    const mc = `Capital of the Philippines ${fx.run}`;
    const tf = `The sky is green ${fx.run}`;
    const sa = `Name a primary key ${fx.run}`;

    // Multiple choice through the Manage questions dialog.
    await instructor.reload();
    await instructor.getByLabel("Select activity", { exact: true }).selectOption({ label: title });
    await expect(instructor.getByText("Quiz · 2 attempt(s) · 10 minute limit")).toBeVisible();
    await instructor.getByRole("button", { name: "Manage questions" }).click();
    const dialog = instructor.getByRole("dialog");
    await dialog.getByLabel("Question", { exact: true }).fill(mc);
    await dialog.getByLabel("Choice 1", { exact: true }).fill("Manila");
    await dialog.getByLabel("Choice 2", { exact: true }).fill("Cebu");
    await dialog.getByLabel("Correct answer: Choice 1").check();
    await dialog.getByLabel("Points", { exact: true }).fill("4");
    await dialog.getByRole("button", { name: "Add question" }).click();
    await expect(instructor.getByText("Question added.", { exact: true })).toBeVisible();
    await expect(dialog.getByText(mc)).toBeVisible();

    // True/false and a manually graded short answer through the API.
    const add = (data: object) => teacher.post(`${quizUrl(quizId)}/questions`, { headers, data });
    expect((await add({ kind: "true_false", prompt: tf, answer: false, points: 3 })).status()).toBe(
      201,
    );
    expect(
      (await add({ kind: "short_answer", prompt: sa, answer: null, points: 3 })).status(),
    ).toBe(201);
    expect(
      (
        await add({ kind: "multiple_choice", prompt: "x", choices: ["only"], answer: 0, points: 1 })
      ).status(),
    ).toBe(400);
    expect(
      (await add({ kind: "true_false", prompt: "x", answer: "yes", points: 1 })).status(),
    ).toBe(400);
    expect((await add({ kind: "true_false", prompt: "x", answer: true, points: 0 })).status()).toBe(
      400,
    );
    const questions = await (await teacher.get(`${quizUrl(quizId)}/questions`)).json();
    expect(questions.total_points).toBe(10);
    expect(questions.has_attempts).toBe(false);

    // Role checks: students never see the question bank with its answers.
    expect((await student.request.get(`${quizUrl(quizId)}/questions`)).status()).toBe(403);
    expect((await student.request.get(`${quizUrl(quizId)}/attempts`)).status()).toBe(403);
    expect((await fx.api.get(`${quizUrl(quizId)}/questions`)).status()).toBe(403);
    expect((await peer.request.get(quizUrl(quizId))).status()).toBe(404);
    expect((await teacher.get(quizUrl(quizId))).status()).toBe(403);

    // Attempt 1: MC right (4), TF wrong (0), short answer needs review.
    const takeQuiz = async (truth: "True" | "False", answer: string) => {
      await student.getByRole("button", { name: "Start quiz" }).click();
      await student.getByLabel("Manila (question 1)").check();
      await student.getByLabel(`${truth} (question 2)`).check();
      await student.getByLabel("Your answer (question 3)").fill(answer);
      student.once("dialog", (confirm) => confirm.accept());
      await student.getByRole("button", { name: "Submit quiz" }).click();
      await expect(student.getByText("Quiz submitted.", { exact: true })).toBeVisible({
        timeout: 30000,
      });
    };
    await openAsStudent(student, title);
    await expect(student.getByText("Time limit: 10 minutes")).toBeVisible();
    await expect(student.getByText("You have not attempted this quiz yet.")).toBeVisible();
    await takeQuiz("True", "id");
    await student.getByRole("button", { name: "Back to quiz details" }).click();
    await expect(student.getByText(/Attempt 1 · Awaiting review/)).toBeVisible();

    let overview = await (await student.request.get(quizUrl(quizId))).json();
    expect(overview.attempts).toHaveLength(1);
    expect(overview.attempts[0].needs_review).toBe(true);
    expect(overview.grade).toBeNull();
    expect(overview.results_visible).toBe(false);
    const first = overview.attempts[0].id as string;
    const hidden = await student.request.get(`/api/quizzes/attempts/${first}/result`);
    expect(hidden.status()).toBe(200);
    const hiddenBody = await hidden.json();
    expect(hiddenBody.answers_revealed).toBe(false);
    expect(hiddenBody.questions).toBeNull();
    expect(JSON.stringify(hiddenBody)).not.toContain("correct_answer");

    // Manual gradebook scores on a quiz are refused; max_points is locked once attempts exist.
    const manual = await teacher.put(`/api/gradebook/courses/${fx.course.id}/grades`, {
      headers,
      data: { student_id: fx.student.id, activity_id: quizId, score: 5 },
    });
    expect(manual.status(), await manual.text()).toBe(422);
    const edit = await teacher.put(`/api/learning/courses/${fx.course.id}/activities/${quizId}`, {
      headers,
      data: {
        title,
        description: "Answer the question in two sentences.",
        due_date: future(3),
        max_points: 20,
        kind: "quiz",
        attempts_allowed: 2,
        time_limit_minutes: 10,
      },
    });
    expect(edit.status(), await edit.text()).toBe(409);
    expect((await teacher.get(`${quizUrl(quizId)}/questions`)).status()).toBe(200);
    expect(
      (await add({ kind: "true_false", prompt: "late", answer: true, points: 1 })).status(),
    ).toBe(409);

    // Instructor reviews the short answer in Attempts: 3/3 gives 7/10.
    const review = async (attemptLabel: string, points: string) => {
      await instructor.reload();
      await instructor
        .getByLabel("Select activity", { exact: true })
        .selectOption({ label: title });
      await instructor.getByRole("button", { name: "Attempts", exact: true }).click();
      const attempts = instructor.getByRole("dialog");
      await attempts.locator("summary").filter({ hasText: attemptLabel }).click();
      await attempts.getByLabel(`Points for ${sa}`, { exact: true }).fill(points);
      await attempts.getByRole("button", { name: "Save review" }).click();
      await expect(instructor.getByText("Review saved.", { exact: true })).toBeVisible();
    };
    await review("Attempt 1", "3");
    overview = await (await student.request.get(quizUrl(quizId))).json();
    expect(overview.grade).toBe(7);
    let book = await readBook(teacher, fx.course.id);
    expect(book.students.find((s) => s.id === fx.student.id)!.grades[quizId]!.score).toBe("7.00");

    // Attempt 2 scores higher (4 + 3 + 2 = 9); the grade follows the best attempt.
    await openAsStudent(student, title);
    await expect(student.getByText(/Attempt 1 · Score 7/)).toBeVisible();
    await takeQuiz("False", "id");
    overview = await (await student.request.get(quizUrl(quizId))).json();
    expect(overview.attempts).toHaveLength(2);
    expect(overview.grade).toBe(7); // attempt 2 is not counted until it is reviewed
    await review("Attempt 2", "2");
    overview = await (await student.request.get(quizUrl(quizId))).json();
    expect(overview.grade).toBe(9);
    book = await readBook(teacher, fx.course.id);
    expect(book.students.find((s) => s.id === fx.student.id)!.grades[quizId]!.score).toBe("9.00");

    // All attempts used: no third attempt, and the correct answers are now revealed.
    expect(overview.attempts_remaining).toBe(0);
    expect(overview.can_start).toBe(false);
    expect((await student.request.post(`${quizUrl(quizId)}/attempts`, { headers })).status()).toBe(
      409,
    );
    // Correct answers stay hidden until the quiz closes, even after all attempts are used,
    // so a student cannot share the key while classmates can still take it.
    expect(overview.results_visible).toBe(false);
    const second = overview.attempts[1].id as string;
    const shown = await (
      await student.request.get(`/api/quizzes/attempts/${second}/result`)
    ).json();
    expect(shown.answers_revealed).toBe(false);
    expect(JSON.stringify(shown)).not.toContain("correct_answer");

    // The student's Grades page lists the quiz with its best score.
    await student.getByRole("button", { name: "My Grades", exact: true }).click();
    await expect(
      student.locator(".learning-row").filter({ has: student.getByText(title, { exact: true }) }),
    ).toContainText("9.00/10", { timeout: 30000 });

    // Review input is bounded by the question points.
    const answers = (await (await teacher.get(`${quizUrl(quizId)}/attempts`)).json()).attempts[1]
      .answers as { question_id: string; kind: string }[];
    const shortId = answers.find((entry) => entry.kind === "short_answer")!.question_id;
    expect(
      (
        await teacher.put(`/api/quizzes/attempts/${second}/review`, {
          headers,
          data: { answers: [{ question_id: shortId, points_awarded: 3.01 }] },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await teacher.put(`/api/quizzes/attempts/${second}/review`, {
          headers,
          data: { answers: [{ question_id: shortId, points_awarded: 0.125 }] },
        })
      ).status(),
    ).toBe(400);
  } finally {
    await fx.cleanup();
  }
});
