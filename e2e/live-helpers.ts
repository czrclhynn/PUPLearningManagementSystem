import { randomBytes } from "node:crypto";
import { expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import type { AdminData } from "../src/features/admin/types";

export const headers = { "X-LMS-Request": "1" };
export const live = process.env.LMS_LIVE_DEMO === "1";

export async function signIn(page: Page, email: string, password: string) {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

export type Person = { id: string; name: string; email: string };

/**
 * Creates an isolated set of live records (one instructor, two students, one course)
 * and deactivates everything again in `cleanup`.
 */
export async function createFixture(browser: Browser, baseURL: string, label: string) {
  const adminEmail = process.env.LMS_ADMIN_EMAIL;
  const adminPassword = process.env.LMS_ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) throw new Error("Set LMS_ADMIN_EMAIL and LMS_ADMIN_PASSWORD.");
  const run = randomBytes(3).toString("hex");
  const password = randomBytes(18).toString("base64url");
  const contexts = [await browser.newContext({ baseURL })];
  const admin = await contexts[0].newPage();
  await signIn(admin, adminEmail, adminPassword);
  await expect(admin.getByRole("heading", { name: "Platform administration" })).toBeVisible();
  const api = admin.request;

  async function account(kind: "Student" | "Instructor", name: string): Promise<Person> {
    const person = {
      name: `${label} ${name} ${run}`,
      email: `e2e-${label.toLowerCase()}-${name.toLowerCase()}-${run}@example.test`,
    };
    const response = await api.post("/api/admin/accounts", {
      headers,
      data: { ...person, role: kind, status: "Active", password },
    });
    expect(response.status()).toBe(201);
    return { ...person, id: (await response.json()).id };
  }
  const instructor = await account("Instructor", "Teacher");
  const student = await account("Student", "Learner");
  const peer = await account("Student", "Peer");
  const code = `E2E-${run.toUpperCase()}`;
  const created = await api.post("/api/admin/courses", {
    headers,
    data: {
      course_code: code,
      course_name: `${label} COURSE ${run}`,
      description: `${label} automated verification course.`,
      instructor_id: instructor.id,
      status: "Active",
    },
  });
  expect(created.status()).toBe(201);
  const course = { id: (await created.json()).id as string, code, name: `${label} COURSE ${run}` };
  const enrolled = await api.post("/api/admin/enrollments", {
    headers,
    data: { student_id: student.id, course_id: course.id },
  });
  expect(enrolled.status()).toBe(201);

  async function open(person: Person) {
    const context = await browser.newContext({ baseURL });
    contexts.push(context);
    const page = await context.newPage();
    await signIn(page, person.email, password);
    await expect(page.locator(".app-shell")).toBeVisible();
    return page;
  }

  async function cleanup() {
    const records: AdminData = await (await api.get("/api/admin/dashboard")).json();
    for (const enrollment of records.enrollments.filter(
      (item) => item.course_id === course.id && item.status === "Active",
    ))
      await api.patch(`/api/admin/enrollments/${enrollment.id}`, {
        headers,
        data: { status: "Inactive" },
      });
    const row = records.courses.find((item) => item.id === course.id);
    if (row?.status === "Active")
      await api.put(`/api/admin/courses/${course.id}`, {
        headers,
        data: {
          course_code: row.course_code,
          course_name: row.course_name,
          description: row.description,
          instructor_id: row.instructor_id,
          status: "Inactive",
        },
      });
    for (const user of records.accounts.filter(
      (item) => item.email.endsWith(`-${run}@example.test`) && item.status === "Active",
    ))
      await api.put(`/api/admin/accounts/${user.id}`, {
        headers,
        data: { name: user.name, email: user.email, status: "Inactive" },
      });
    for (const context of contexts) await context.close();
  }

  return { run, password, admin, api, instructor, student, peer, course, open, cleanup };
}

export async function createActivity(
  request: APIRequestContext,
  courseId: string,
  data: Record<string, unknown> = {},
) {
  const response = await request.post(`/api/learning/courses/${courseId}/activities`, {
    headers,
    data: {
      title: "E2E ACTIVITY",
      description: "Answer the question in two sentences.",
      due_date: new Date(Date.now() + 3 * 86400000).toISOString(),
      max_points: 50,
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).id as string;
}
