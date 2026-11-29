import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { createActivity, createFixture, headers, live } from "./live-helpers";

/**
 * QA_GUIDE.md section 5 (API coverage matrix) + 4.2/4.4 (refusals, headers):
 * every endpoint is called by the role that should use it and, where the guide says so,
 * by a role that must be refused. Failures are soft so one run reports every endpoint.
 */

type Row = {
  endpoint: string;
  as: string;
  expected: string;
  got: number;
  pass: boolean;
  note: string;
};
const rows: Row[] = [];
const mailDir = process.env.LMS_MAIL_CAPTURE_DIR;
const report = process.env.LMS_QA_REPORT;
const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const today = new Date().toISOString().slice(0, 10);

async function check(
  endpoint: string,
  as: string,
  call: Promise<APIResponse>,
  expected: number | number[] | "2xx",
  message?: string,
) {
  const res = await call;
  const got = res.status();
  let text = "";
  try {
    text = await res.text();
  } catch {
    /* empty */
  }
  const okStatus =
    expected === "2xx"
      ? got >= 200 && got < 300
      : Array.isArray(expected)
        ? expected.includes(got)
        : got === expected;
  const okMsg = !message || text.includes(message);
  const pass = okStatus && okMsg;
  rows.push({
    endpoint,
    as,
    expected: `${expected}${message ? ` "${message}"` : ""}`,
    got,
    pass,
    note: pass ? "" : text.slice(0, 200),
  });
  expect.soft(pass, `${as} ${endpoint} → ${got} ${text.slice(0, 200)}`).toBe(true);
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { res, json, text, got };
}

const idOf = (j: any): string | undefined =>
  j?.id ??
  j?.row?.id ??
  j?.attempt?.id ??
  j?.thread?.id ??
  j?.reply?.id ??
  j?.announcement?.id ??
  j?.note?.id ??
  j?.task?.id ??
  j?.event?.id;

test("QA guide: every API endpoint and role check", async ({ browser }, info) => {
  test.skip(!live || info.project.name !== "desktop", "Requires a running LMS and Supabase.");
  test.setTimeout(600000);
  const baseURL = info.project.use.baseURL!;
  const fx = await createFixture(browser, baseURL, "QAEP");
  const A = fx.api;
  try {
    const inst = (await fx.open(fx.instructor)).request;
    const stud = (await fx.open(fx.student)).request;
    const peer = (await fx.open(fx.peer)).request;
    const anon = (await browser.newContext({ baseURL })).request;
    const c = fx.course.id;
    const L = `/api/learning/courses/${c}`;
    const post = (r: APIRequestContext, url: string, data?: unknown) =>
      r.post(url, { headers, data });
    const put = (r: APIRequestContext, url: string, data: unknown) => r.put(url, { headers, data });
    const patch = (r: APIRequestContext, url: string, data: unknown) =>
      r.patch(url, { headers, data });
    const del = (r: APIRequestContext, url: string) => r.delete(url, { headers });

    // ---------- 1. Smoke + Auth ----------
    await check("GET /health", "anon", anon.get("http://127.0.0.1:3002/health"), 200);
    await check("GET /api/health/database", "anon", anon.get("/api/health/database"), 200);
    await check("GET /api/auth/session", "student", stud.get("/api/auth/session"), 200);
    await check("GET /api/auth/session", "anon", anon.get("/api/auth/session"), 401);
    await check(
      "POST /api/auth/login (bad password)",
      "anon",
      post(anon, "/api/auth/login", { email: fx.student.email, password: "wrong-password-123" }),
      401,
      "That email or password is incorrect",
    );
    const regEmail = `e2e-qaep-reg-${fx.run}@example.test`;
    await check(
      "POST /api/auth/instructor-registration",
      "anon",
      post(anon, "/api/auth/instructor-registration", {
        name: `QAEP Pending ${fx.run}`,
        email: regEmail,
        password: fx.password,
      }),
      202,
    );
    await check(
      "POST /api/auth/login (pending instructor)",
      "anon",
      post(anon, "/api/auth/login", { email: regEmail, password: fx.password }),
      401,
    );

    // ---------- 4.2 Refusals ----------
    await check(
      "GET /api/learning",
      "anon",
      anon.get("/api/learning"),
      401,
      "Sign in to continue.",
    );
    await check(
      "GET /api/admin/dashboard",
      "student",
      stud.get("/api/admin/dashboard"),
      403,
      "Administrator access is required.",
    );
    await check(
      "POST /api/admin/accounts",
      "instructor",
      post(inst, "/api/admin/accounts", {
        name: "x",
        email: "x@example.test",
        password: fx.password,
        role: "Student",
        status: "Active",
      }),
      403,
      "Administrator access is required.",
    );
    await check(
      "POST /api/learning/courses/:id/activities",
      "student",
      post(stud, `${L}/activities`, {
        title: "x",
        description: "x",
        due_date: future(2),
        max_points: 10,
      }),
      403,
      "Instructor access is required.",
    );
    await check(
      "GET /api/gradebook/courses/:id",
      "student",
      stud.get(`/api/gradebook/courses/${c}`),
      403,
      "Staff access is required.",
    );
    await check(
      "GET /api/gradebook/mine",
      "instructor",
      inst.get("/api/gradebook/mine"),
      403,
      "Student access is required.",
    );
    await check(
      "GET /api/analytics/courses/:id",
      "student",
      stud.get(`/api/analytics/courses/${c}`),
      403,
      "Instructor or administrator access is required.",
    );
    await check(
      "POST /api/announcements",
      "student",
      post(stud, "/api/announcements", { course_id: c, title: "x", body: "x" }),
      403,
      "Staff access is required to post announcements.",
    );
    await check(
      "POST /api/announcements (all courses)",
      "instructor",
      post(inst, "/api/announcements", { course_id: null, title: "x", body: "x" }),
      403,
      "Only administrators can post to all courses.",
    );
    await check(
      "GET /api/learning/courses/:id (staff-only detail)",
      "student",
      stud.get(L),
      403,
      "Staff access is required.",
    );
    await check(
      "POST without X-LMS-Request",
      "student",
      stud.post("/api/notes", { data: { title: "x" } }),
      403,
      "Request could not be verified.",
    );
    await check(
      "PUT /api/account/profile (extra field role)",
      "student",
      put(stud, "/api/account/profile", { name: "x", role: "Administrator" }),
      400,
      "Check the required fields and try again.",
    );
    await check(
      "PUT /api/account/profile (body > 32 KB)",
      "student",
      put(stud, "/api/account/profile", { name: "x".repeat(40000) }),
      413,
    );
    const sessionHead = await stud.get("/api/auth/session");
    rows.push({
      endpoint: "Cache-Control: no-store on /api",
      as: "student",
      expected: "no-store",
      got: sessionHead.status(),
      pass: (sessionHead.headers()["cache-control"] ?? "").includes("no-store"),
      note: sessionHead.headers()["cache-control"] ?? "(missing)",
    });

    // ---------- Administration ----------
    await check("GET /api/admin/dashboard", "admin", A.get("/api/admin/dashboard"), 200);
    const accounts = await check(
      "GET /api/admin/accounts",
      "admin",
      A.get(`/api/admin/accounts?q=${encodeURIComponent(fx.run)}`),
      200,
    );
    const extra = await check(
      "POST /api/admin/accounts",
      "admin",
      post(A, "/api/admin/accounts", {
        name: `QAEP Extra ${fx.run}`,
        email: `e2e-qaep-extra-${fx.run}@example.test`,
        password: fx.password,
        role: "Student",
        status: "Active",
      }),
      201,
    );
    await check(
      "POST /api/admin/accounts (duplicate)",
      "admin",
      post(A, "/api/admin/accounts", {
        name: "dup",
        email: fx.student.email,
        password: fx.password,
        role: "Student",
        status: "Active",
      }),
      409,
    );
    await check(
      "PUT /api/admin/accounts/:id",
      "admin",
      put(A, `/api/admin/accounts/${extra.json?.id}`, {
        name: `QAEP Extra Renamed ${fx.run}`,
        email: `e2e-qaep-extra-${fx.run}@example.test`,
        status: "Active",
      }),
      "2xx",
    );
    const pendingList = await A.get(`/api/admin/accounts?q=${encodeURIComponent(regEmail)}`);
    const pj = await pendingList.json();
    const pending = (pj.accounts ?? pj.items ?? pj.rows ?? pj).find?.(
      (u: { email: string }) => u.email === regEmail,
    );
    await check(
      "PATCH /api/admin/accounts/:id/instructor-approval",
      "admin",
      patch(A, `/api/admin/accounts/${pending?.id}/instructor-approval`, { decision: "Rejected" }),
      "2xx",
    );
    void accounts;
    await check("GET /api/admin/courses", "admin", A.get("/api/admin/courses"), 200);
    const course2 = await check(
      "POST /api/admin/courses",
      "admin",
      post(A, "/api/admin/courses", {
        course_code: `QE-${fx.run.toUpperCase()}`,
        course_name: `QAEP Second ${fx.run}`,
        description: "QA endpoint sweep course.",
        instructor_id: fx.instructor.id,
        status: "Active",
      }),
      201,
    );
    await check(
      "PUT /api/admin/courses/:id",
      "admin",
      put(A, `/api/admin/courses/${course2.json?.id}`, {
        course_code: `QE-${fx.run.toUpperCase()}`,
        course_name: `QAEP Second Renamed ${fx.run}`,
        description: "QA endpoint sweep course.",
        instructor_id: fx.instructor.id,
        status: "Active",
      }),
      "2xx",
    );
    await check(
      "GET /api/admin/enrollments",
      "admin",
      A.get(`/api/admin/enrollments?courseId=${c}&pageSize=100`),
      200,
    );
    const enr = await check(
      "POST /api/admin/enrollments",
      "admin",
      post(A, "/api/admin/enrollments", { student_id: fx.peer.id, course_id: course2.json?.id }),
      201,
    );
    await check(
      "PATCH /api/admin/enrollments/:id",
      "admin",
      patch(A, `/api/admin/enrollments/${enr.json?.id}`, { status: "Inactive" }),
      "2xx",
    );
    const imp = await check(
      "POST /api/admin/import/students (dry run)",
      "admin",
      post(A, "/api/admin/import/students", {
        csv: `name,email,password\nQAEP Import ${fx.run},e2e-qaep-imp-${fx.run}@example.test,${fx.password}`,
        dry_run: true,
      }),
      200,
    );
    void imp;
    await check(
      "POST /api/admin/import/enrollments (dry run)",
      "admin",
      post(A, "/api/admin/import/enrollments", {
        csv: `email,course_code\n${fx.peer.email},${fx.course.code}`,
        dry_run: true,
      }),
      200,
    );
    await check("GET /api/admin/terms", "admin", A.get("/api/admin/terms"), 200);
    const termName = `QAEP ${fx.run} Term`;
    const term = await check(
      "POST /api/admin/terms",
      "admin",
      post(A, "/api/admin/terms", {
        name: termName,
        starts_on: "2031-01-01",
        ends_on: "2031-05-31",
      }),
      201,
    );
    await check(
      "POST /api/admin/terms (end before start)",
      "admin",
      post(A, "/api/admin/terms", {
        name: `${termName} bad`,
        starts_on: "2031-06-01",
        ends_on: "2031-05-01",
      }),
      422,
      "The term must end after it starts.",
    );
    await check(
      "PUT /api/admin/terms/:id",
      "admin",
      put(A, `/api/admin/terms/${term.json?.id}`, {
        name: `${termName} R`,
        starts_on: "2031-01-01",
        ends_on: "2031-05-31",
      }),
      "2xx",
    );
    // Setting current would change the real current term; only check the role gate + 404 path.
    await check(
      "POST /api/admin/terms/:id/current",
      "instructor",
      post(inst, `/api/admin/terms/${term.json?.id}/current`),
      403,
    );
    await check(
      "POST /api/admin/terms/:id/current (unknown id)",
      "admin",
      post(A, "/api/admin/terms/00000000-0000-4000-8000-000000000000/current"),
      404,
    );
    await check(
      "GET /api/terms/current",
      "instructor",
      inst.get("/api/terms/current"),
      [200, 204, 404],
    );

    // ---------- Learning ----------
    await check("GET /api/learning", "instructor", inst.get("/api/learning"), 200);
    await check("GET /api/learning", "student", stud.get("/api/learning"), 200);
    await check("GET /api/learning/courses/:id", "admin", A.get(L), 200);
    const textAct = await createActivity(inst, c, {
      title: `QAEP TEXT ${fx.run}`,
      submission_type: "text",
    });
    rows.push({
      endpoint: "POST /api/learning/courses/:id/activities",
      as: "instructor",
      expected: "201",
      got: 201,
      pass: true,
      note: "",
    });
    const fileAct = await createActivity(inst, c, {
      title: `QAEP FILE ${fx.run}`,
      submission_type: "file",
    });
    await check(
      "PUT /api/learning/courses/:id/activities/:aid",
      "instructor",
      put(inst, `${L}/activities/${textAct}`, {
        title: `QAEP TEXT ${fx.run} v2`,
        description: "Answer in two sentences.",
        due_date: future(3),
        max_points: 50,
        submission_type: "text",
      }),
      "2xx",
    );
    await check(
      "POST …/submit",
      "student",
      post(stud, `${L}/activities/${textAct}/submit`, { response: "My first answer." }),
      "2xx",
    );
    await check(
      "POST …/submit",
      "instructor",
      post(inst, `${L}/activities/${textAct}/submit`, { response: "x" }),
      403,
      "Student access is required.",
    );
    // File upload: signed URL → PUT bytes to storage → submit
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    const up = await check(
      "POST …/upload-url",
      "student",
      post(stud, `${L}/activities/${fileAct}/upload-url`, {
        file_name: "answer.pdf",
        file_size: pdf.length,
        file_type: "application/pdf",
      }),
      200,
    );
    let fileSubmitted = false;
    if (up.json?.upload_url) {
      const putRes = await stud.put(up.json.upload_url, {
        headers: { "Content-Type": "application/pdf" },
        data: pdf,
      });
      rows.push({
        endpoint: "PUT <signed storage upload URL>",
        as: "student",
        expected: "2xx",
        got: putRes.status(),
        pass: putRes.ok(),
        note: putRes.ok() ? "" : (await putRes.text()).slice(0, 200),
      });
      const sub = await check(
        "POST …/submit (file)",
        "student",
        post(stud, `${L}/activities/${fileAct}/submit`, {
          file: {
            path: up.json.path,
            name: "answer.pdf",
            size: pdf.length,
            type: "application/pdf",
          },
        }),
        "2xx",
      );
      fileSubmitted = sub.got < 300;
    }
    await check(
      "POST …/upload-url",
      "instructor",
      post(inst, `${L}/activities/${fileAct}/upload-url`, {
        file_name: "a.pdf",
        file_size: 10,
        file_type: "application/pdf",
      }),
      403,
    );
    const detail = (await (await inst.get(L)).json()) as {
      submissions: { activity_id: string; submission_id: string; student_id?: string }[];
    };
    const textSub = detail.submissions.find((s) => s.activity_id === textAct)?.submission_id;
    const fileSub = detail.submissions.find((s) => s.activity_id === fileAct)?.submission_id;
    if (fileSubmitted && fileSub) {
      const fileUrl = `${L}/activities/${fileAct}/submissions/${fileSub}/file`;
      await check("GET …/submissions/:sid/file", "instructor", inst.get(fileUrl), 200);
      await check("GET …/submissions/:sid/file", "owner student", stud.get(fileUrl), 200);
      await check("GET …/submissions/:sid/file", "other student", peer.get(fileUrl), 404);
    }
    const returnUrl = `${L}/activities/${textAct}/submissions/${textSub}/return`;
    await check(
      "POST …/submissions/:sid/return",
      "instructor",
      post(inst, returnUrl, { comment: "Please expand.", revision_due_at: future(2) }),
      "2xx",
    );
    await check(
      "POST …/submit (revision)",
      "student",
      post(stud, `${L}/activities/${textAct}/submit`, { response: "My revised, longer answer." }),
      "2xx",
    );
    if (fileSubmitted && fileSub) {
      await check(
        "GET …/submissions/:sid/versions/:n/file",
        "instructor",
        inst.get(`${L}/activities/${fileAct}/submissions/${fileSub}/versions/1/file`),
        [200, 404],
      );
    }
    await check(
      "GET …/submissions/:sid/versions/:n/file (text-only version)",
      "instructor",
      inst.get(`${L}/activities/${textAct}/submissions/${textSub}/versions/1/file`),
      404,
    );
    await check(
      "PUT …/submissions/:sid/grade",
      "instructor",
      put(inst, `${L}/activities/${textAct}/submissions/${textSub}/grade`, {
        score: 42,
        feedback: "Good revision.",
      }),
      "2xx",
    );
    await check(
      "PUT …/submissions/:sid/grade",
      "student",
      put(stud, `${L}/activities/${textAct}/submissions/${textSub}/grade`, {
        score: 50,
        feedback: "",
      }),
      403,
    );

    // ---------- Quizzes ----------
    const quiz = await createActivity(inst, c, {
      title: `QAEP QUIZ ${fx.run}`,
      kind: "quiz",
      attempts_allowed: 2,
      max_points: 10,
    });
    const Q = `/api/quizzes/${quiz}`;
    await check(`GET /api/quizzes/:aid/questions`, "instructor", inst.get(`${Q}/questions`), 200);
    await check(
      "GET /api/quizzes/:aid/questions",
      "student",
      stud.get(`${Q}/questions`),
      403,
      "This action is for the course instructor.",
    );
    const q1 = await check(
      "POST /api/quizzes/:aid/questions (MC)",
      "instructor",
      post(inst, `${Q}/questions`, {
        kind: "multiple_choice",
        prompt: "2 + 2 = ?",
        choices: ["3", "4"],
        answer: 1,
        points: 5,
      }),
      201,
    );
    const q2 = await check(
      "POST /api/quizzes/:aid/questions (TF)",
      "instructor",
      post(inst, `${Q}/questions`, {
        kind: "true_false",
        prompt: "Sky is blue.",
        answer: true,
        points: 3,
      }),
      201,
    );
    const q3 = await check(
      "POST /api/quizzes/:aid/questions (SA)",
      "instructor",
      post(inst, `${Q}/questions`, {
        kind: "short_answer",
        prompt: "Explain OOP.",
        answer: null,
        points: 2,
      }),
      201,
    );
    const ids = [idOf(q1.json), idOf(q2.json), idOf(q3.json)] as string[];
    await check(
      "PATCH /api/quizzes/:aid/questions/:qid",
      "instructor",
      patch(inst, `${Q}/questions/${ids[1]}`, { prompt: "The sky is blue." }),
      "2xx",
    );
    await check(
      "PUT /api/quizzes/:aid/questions/order",
      "instructor",
      put(inst, `${Q}/questions/order`, { ids: [ids[2], ids[0], ids[1]] }),
      "2xx",
    );
    await check("GET /api/quizzes/:aid", "student", stud.get(Q), 200);
    await check(
      "POST /api/quizzes/:aid/attempts",
      "admin",
      post(A, `${Q}/attempts`),
      403,
      "Quizzes are available to students and instructors.",
    );
    const att = await check(
      "POST /api/quizzes/:aid/attempts",
      "student",
      post(stud, `${Q}/attempts`),
      [200, 201],
    );
    const attemptId = idOf(att.json) as string;
    await check(
      "GET /api/quizzes/attempts/:id",
      "student",
      stud.get(`/api/quizzes/attempts/${attemptId}`),
      200,
    );
    await check(
      "GET /api/quizzes/attempts/:id",
      "other student",
      peer.get(`/api/quizzes/attempts/${attemptId}`),
      [403, 404],
    );
    await check(
      "PUT /api/quizzes/attempts/:id/answers",
      "student",
      put(stud, `/api/quizzes/attempts/${attemptId}/answers`, {
        answers: [{ question_id: ids[0], answer: 1 }],
      }),
      "2xx",
    );
    await check(
      "POST /api/quizzes/attempts/:id/submit",
      "student",
      post(stud, `/api/quizzes/attempts/${attemptId}/submit`, {
        answers: [
          { question_id: ids[0], answer: 1 },
          { question_id: ids[1], answer: true },
          { question_id: ids[2], answer: "Objects bundle data and behaviour." },
        ],
      }),
      "2xx",
    );
    await check(
      "GET /api/quizzes/attempts/:id/result",
      "student",
      stud.get(`/api/quizzes/attempts/${attemptId}/result`),
      200,
    );
    await check("GET /api/quizzes/:aid/attempts", "instructor", inst.get(`${Q}/attempts`), 200);
    await check("GET /api/quizzes/:aid/attempts", "student", stud.get(`${Q}/attempts`), 403);
    await check(
      "PUT /api/quizzes/attempts/:id/review",
      "instructor",
      put(inst, `/api/quizzes/attempts/${attemptId}/review`, {
        answers: [{ question_id: ids[2], points_awarded: 2 }],
      }),
      "2xx",
    );

    // ---------- Grading, attendance, analytics ----------
    const gb = await check(
      "GET /api/gradebook/courses/:id",
      "instructor",
      inst.get(`/api/gradebook/courses/${c}`),
      200,
    );
    await check(
      "GET /api/gradebook/courses/:id",
      "admin",
      A.get(`/api/gradebook/courses/${c}`),
      200,
    );
    const cats = (gb.json?.categories ?? []) as {
      id: string;
      name: string;
      weight_percent: string | number;
    }[];
    const catBody = cats.length
      ? cats.map((x) => ({ id: x.id, name: x.name, weight_percent: Number(x.weight_percent) }))
      : [{ name: "Assignments", weight_percent: 100 }];
    const savedCats = await check(
      "PUT /api/gradebook/courses/:id/categories",
      "instructor",
      put(inst, `/api/gradebook/courses/${c}/categories`, { categories: catBody }),
      "2xx",
    );
    void savedCats;
    const gb2 = (await (await inst.get(`/api/gradebook/courses/${c}`)).json()) as {
      categories: { id: string }[];
    };
    await check(
      "PATCH /api/gradebook/courses/:id/activities/:aid",
      "instructor",
      patch(inst, `/api/gradebook/courses/${c}/activities/${fileAct}`, {
        category_id: gb2.categories?.[0]?.id ?? null,
      }),
      "2xx",
    );
    await check(
      "PUT /api/gradebook/courses/:id/grades",
      "instructor",
      put(inst, `/api/gradebook/courses/${c}/grades`, {
        student_id: fx.student.id,
        activity_id: fileAct,
        score: 45,
        feedback: "Nice file.",
      }),
      "2xx",
    );
    await check(
      "GET /api/gradebook/courses/:id/history",
      "instructor",
      inst.get(
        `/api/gradebook/courses/${c}/history?student_id=${fx.student.id}&activity_id=${textAct}`,
      ),
      200,
    );
    const csv = await check(
      "GET /api/gradebook/courses/:id/export.csv",
      "instructor",
      inst.get(`/api/gradebook/courses/${c}/export.csv`),
      200,
    );
    rows.push({
      endpoint: "export.csv content-type",
      as: "instructor",
      expected: "text/csv",
      got: csv.got,
      pass: (csv.res.headers()["content-type"] ?? "").includes("text/csv"),
      note: csv.res.headers()["content-type"] ?? "",
    });
    await check("GET /api/gradebook/mine", "student", stud.get("/api/gradebook/mine"), 200);
    await check(
      "GET /api/attendance/courses/:id",
      "instructor",
      inst.get(`/api/attendance/courses/${c}?date=${today}`),
      200,
    );
    await check(
      "GET /api/attendance/courses/:id",
      "admin",
      A.get(`/api/attendance/courses/${c}?date=${today}`),
      200,
    );
    await check(
      "PUT /api/attendance/courses/:id",
      "instructor",
      put(inst, `/api/attendance/courses/${c}`, {
        session_date: today,
        records: [{ student_id: fx.student.id, status: "Present", remarks: null }],
      }),
      "2xx",
    );
    await check(
      "PUT /api/attendance/courses/:id",
      "student",
      put(stud, `/api/attendance/courses/${c}`, {
        session_date: today,
        records: [{ student_id: fx.student.id, status: "Present" }],
      }),
      403,
    );
    await check(
      "GET /api/attendance/courses/:id/summary",
      "instructor",
      inst.get(`/api/attendance/courses/${c}/summary`),
      200,
    );
    await check(
      "GET /api/attendance/courses/:id/summary",
      "admin",
      A.get(`/api/attendance/courses/${c}/summary`),
      200,
    );
    await check("GET /api/attendance/mine", "student", stud.get("/api/attendance/mine"), 200);
    await check(
      "GET /api/analytics/courses/:id",
      "instructor",
      inst.get(`/api/analytics/courses/${c}`),
      200,
    );
    await check(
      "GET /api/analytics/courses/:id",
      "admin",
      A.get(`/api/analytics/courses/${c}`),
      200,
    );

    // ---------- Communication ----------
    const ann = await check(
      "POST /api/announcements (course)",
      "instructor",
      post(inst, "/api/announcements", {
        course_id: c,
        title: `QAEP Ann ${fx.run}`,
        body: "<script>alert(1)</script> Hello class.",
      }),
      201,
    );
    const annId = idOf(ann.json) as string;
    const globalAnn = await check(
      "POST /api/announcements (all courses)",
      "admin",
      post(A, "/api/announcements", {
        course_id: null,
        title: `QAEP Global ${fx.run}`,
        body: "Hi all.",
      }),
      201,
    );
    await check("GET /api/announcements", "student", stud.get("/api/announcements"), 200);
    await check(
      "GET /api/announcements/unread-count",
      "student",
      stud.get("/api/announcements/unread-count"),
      200,
    );
    await check(
      "POST /api/announcements/:id/read",
      "student",
      post(stud, `/api/announcements/${annId}/read`),
      "2xx",
    );
    await check(
      "POST /api/announcements/read-all",
      "student",
      post(stud, "/api/announcements/read-all"),
      "2xx",
    );
    await check(
      "PATCH /api/announcements/:id",
      "instructor (author)",
      patch(inst, `/api/announcements/${annId}`, { pinned: true }),
      "2xx",
    );
    await check(
      "PATCH /api/announcements/:id",
      "student",
      patch(stud, `/api/announcements/${annId}`, { pinned: false }),
      [403, 404],
    );
    await check(
      "PATCH /api/announcements/:id (deactivate)",
      "admin",
      patch(A, `/api/announcements/${idOf(globalAnn.json)}`, { status: "Inactive" }),
      "2xx",
    );

    const th = await check(
      "POST /api/discussions",
      "student",
      post(stud, "/api/discussions", {
        course_id: c,
        title: `QAEP Thread ${fx.run}`,
        body: "Question?",
      }),
      201,
    );
    const thId = idOf(th.json) as string;
    await check("GET /api/discussions", "student", stud.get(`/api/discussions?courseId=${c}`), 200);
    await check(
      "GET /api/discussions/:id",
      "instructor",
      inst.get(`/api/discussions/${thId}`),
      200,
    );
    await check(
      "GET /api/discussions/:id",
      "non-enrolled student",
      peer.get(`/api/discussions/${thId}`),
      404,
    );
    const rep = await check(
      "POST /api/discussions/:id/replies",
      "instructor",
      post(inst, `/api/discussions/${thId}/replies`, { body: "Answer." }),
      201,
    );
    const thread = (await (await stud.get(`/api/discussions/${thId}`)).json()) as {
      replies?: { id: string }[];
    };
    const repId = idOf(rep.json) ?? thread.replies?.[0]?.id;
    await check(
      "PATCH /api/discussions/:id/replies/:rid",
      "instructor (author)",
      patch(inst, `/api/discussions/${thId}/replies/${repId}`, { body: "Answer, edited." }),
      "2xx",
    );
    await check(
      "PATCH /api/discussions/:id/replies/:rid",
      "student (not author)",
      patch(stud, `/api/discussions/${thId}/replies/${repId}`, { body: "hijack" }),
      [403, 404],
    );
    await check(
      "PATCH /api/discussions/:id",
      "instructor (moderator)",
      patch(inst, `/api/discussions/${thId}`, { pinned: true, locked: true }),
      "2xx",
    );
    await check(
      "POST /api/discussions/:id/replies (locked)",
      "student",
      post(stud, `/api/discussions/${thId}/replies`, { body: "Can I still reply?" }),
      [400, 403, 409],
    );

    const notes = await check(
      "GET /api/notifications",
      "student",
      stud.get("/api/notifications"),
      200,
    );
    const list = (notes.json?.notifications ?? notes.json?.items ?? notes.json ?? []) as {
      id: string;
    }[];
    rows.push({
      endpoint: "notifications generated (activity/grade/announcement/return)",
      as: "student",
      expected: ">= 1",
      got: Array.isArray(list) ? list.length : -1,
      pass: Array.isArray(list) && list.length > 0,
      note: "",
    });
    if (Array.isArray(list) && list[0])
      await check(
        "POST /api/notifications/:id/read",
        "student",
        post(stud, `/api/notifications/${list[0].id}/read`),
        "2xx",
      );
    await check(
      "POST /api/notifications/read-all",
      "student",
      post(stud, "/api/notifications/read-all"),
      "2xx",
    );
    await check(
      "GET /api/search",
      "student",
      stud.get(`/api/search?q=${encodeURIComponent("QAEP")}`),
      200,
    );
    await check(
      "GET /api/search",
      "admin",
      A.get(`/api/search?q=${encodeURIComponent(fx.run)}`),
      200,
    );

    // ---------- Personal tools ----------
    const from = new Date(Date.now() - 86400000).toISOString();
    const to = new Date(Date.now() + 30 * 86400000).toISOString();
    await check(
      "GET /api/calendar",
      "student",
      stud.get(`/api/calendar?${new URLSearchParams({ from, to })}`),
      200,
    );
    const ev = await check(
      "POST /api/calendar/events",
      "student",
      post(stud, "/api/calendar/events", {
        title: "QAEP study",
        starts_at: future(1),
        kind: "study",
        course_id: c,
      }),
      201,
    );
    const evId = idOf(ev.json);
    await check(
      "PATCH /api/calendar/events/:id",
      "owner",
      patch(stud, `/api/calendar/events/${evId}`, { title: "QAEP study 2" }),
      "2xx",
    );
    await check(
      "PATCH /api/calendar/events/:id",
      "other user",
      patch(peer, `/api/calendar/events/${evId}`, { title: "x" }),
      404,
    );
    await check(
      "DELETE /api/calendar/events/:id",
      "owner",
      del(stud, `/api/calendar/events/${evId}`),
      "2xx",
    );

    await check("GET /api/notes", "admin", A.get("/api/notes"), 200);
    const note = await check(
      "POST /api/notes",
      "student",
      post(stud, "/api/notes", {
        title: "QAEP note",
        body: "<script>alert(1)</script>",
        course_id: c,
      }),
      201,
    );
    const noteId = idOf(note.json);
    await check(
      "PATCH /api/notes/:id",
      "owner",
      patch(stud, `/api/notes/${noteId}`, { bookmarked: true }),
      "2xx",
    );
    await check(
      "PATCH /api/notes/:id",
      "other user",
      patch(peer, `/api/notes/${noteId}`, { bookmarked: false }),
      404,
    );
    await check("DELETE /api/notes/:id", "owner", del(stud, `/api/notes/${noteId}`), "2xx");

    await check("GET /api/planner", "instructor", inst.get("/api/planner"), 200);
    const t1 = await check(
      "POST /api/planner",
      "student",
      post(stud, "/api/planner", { title: "QAEP task 1", due_date: today }),
      201,
    );
    const t2 = await check(
      "POST /api/planner",
      "student",
      post(stud, "/api/planner", { title: "QAEP task 2" }),
      201,
    );
    const [t1Id, t2Id] = [idOf(t1.json), idOf(t2.json)];
    await check(
      "PUT /api/planner/order",
      "owner",
      put(stud, "/api/planner/order", { ids: [t2Id, t1Id] }),
      [200, 204, 400],
    );
    await check(
      "PATCH /api/planner/:id",
      "owner",
      patch(stud, `/api/planner/${t1Id}`, { done: true }),
      "2xx",
    );
    await check(
      "PATCH /api/planner/:id",
      "other user",
      patch(peer, `/api/planner/${t1Id}`, { done: false }),
      404,
    );
    await check("DELETE /api/planner/:id", "owner", del(stud, `/api/planner/${t1Id}`), "2xx");
    await check("DELETE /api/planner/:id", "owner", del(stud, `/api/planner/${t2Id}`), "2xx");

    // ---------- Account + password reset + logout ----------
    await check(
      "PUT /api/account/profile",
      "student",
      put(stud, "/api/account/profile", { name: `${fx.student.name} Q` }),
      "2xx",
    );
    await check(
      "PUT /api/account/password (wrong current)",
      "peer",
      put(peer, "/api/account/password", {
        current_password: "not-the-password",
        new_password: `${fx.password}-x`,
      }),
      [400, 401, 403],
    );
    await check(
      "PUT /api/account/password",
      "peer",
      put(peer, "/api/account/password", {
        current_password: fx.password,
        new_password: `${fx.password}-x`,
      }),
      "2xx",
    );
    await check(
      "POST /api/auth/password-reset/request",
      "anon",
      post(anon, "/api/auth/password-reset/request", { email: fx.student.email }),
      [200, 202],
      "If that account exists",
    );
    let token: string | undefined;
    if (mailDir) {
      await new Promise((r) => setTimeout(r, 1500));
      const names = (await readdir(mailDir))
        .filter((n) => n.endsWith(".json"))
        .sort()
        .reverse();
      for (const n of names.slice(0, 50)) {
        const m = JSON.parse(await readFile(join(mailDir, n), "utf8"));
        if (String(m.to).toLowerCase() === fx.student.email.toLowerCase()) {
          token = /token=([a-f0-9]{64})/.exec(m.text)?.[1];
          if (token) break;
        }
      }
    }
    rows.push({
      endpoint: "reset email captured with token",
      as: "mail",
      expected: "token",
      got: token ? 1 : 0,
      pass: !!token,
      note: mailDir ? "" : "LMS_MAIL_CAPTURE_DIR not set",
    });
    await check(
      "POST /api/auth/password-reset/confirm (bad token)",
      "anon",
      post(anon, "/api/auth/password-reset/confirm", {
        token: "0".repeat(64),
        new_password: `${fx.password}-r`,
      }),
      400,
      "This reset link is invalid or has expired.",
    );
    if (token) {
      await check(
        "POST /api/auth/password-reset/confirm",
        "anon",
        post(anon, "/api/auth/password-reset/confirm", { token, new_password: `${fx.password}-r` }),
        "2xx",
      );
      await check(
        "POST /api/auth/password-reset/confirm (reuse token)",
        "anon",
        post(anon, "/api/auth/password-reset/confirm", { token, new_password: `${fx.password}-z` }),
        400,
      );
      await check(
        "POST /api/auth/login (new password)",
        "anon",
        post(anon, "/api/auth/login", { email: fx.student.email, password: `${fx.password}-r` }),
        200,
      );
      const cookie = (await anon.storageState()).cookies.find((x) => x.name === "pup_session");
      rows.push({
        endpoint: "pup_session cookie HttpOnly + SameSite=Lax",
        as: "anon",
        expected: "HttpOnly Lax",
        got: cookie ? 1 : 0,
        pass: !!cookie?.httpOnly && cookie?.sameSite === "Lax",
        note: JSON.stringify({ httpOnly: cookie?.httpOnly, sameSite: cookie?.sameSite }),
      });
      await check("POST /api/auth/logout", "student", post(anon, "/api/auth/logout"), "2xx");
      await check(
        "GET /api/auth/session (after logout)",
        "student",
        anon.get("/api/auth/session"),
        401,
      );
    }

    // Cleanup the extra records this sweep made.
    if (course2.json?.id)
      await put(A, `/api/admin/courses/${course2.json.id}`, {
        course_code: `QE-${fx.run.toUpperCase()}`,
        course_name: `QAEP Second Renamed ${fx.run}`,
        description: "QA endpoint sweep course.",
        instructor_id: fx.instructor.id,
        status: "Inactive",
      });
    if (extra.json?.id)
      await put(A, `/api/admin/accounts/${extra.json.id}`, {
        name: `QAEP Extra Renamed ${fx.run}`,
        email: `e2e-qaep-extra-${fx.run}@example.test`,
        status: "Inactive",
      });
  } finally {
    const failed = rows.filter((r) => !r.pass);
    console.log(`\nQA endpoint sweep: ${rows.length - failed.length}/${rows.length} checks passed`);
    for (const r of failed)
      console.log(`FAIL  [${r.as}] ${r.endpoint} expected ${r.expected} got ${r.got} ${r.note}`);
    if (report) await writeFile(report, JSON.stringify(rows, null, 2));
    await fx.cleanup();
  }
});
