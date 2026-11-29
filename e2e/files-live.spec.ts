import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createActivity, createFixture, headers, live } from "./live-helpers";

const pdf = {
  name: "answer.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"),
};

test("a student submits a file and only the right people can download it", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", "Requires the live LMS and Supabase.");
  test.setTimeout(240000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Files");
  try {
    const instructor = await fx.open(fx.instructor);
    const student = await fx.open(fx.student);
    const peer = await fx.open(fx.peer);
    const coursePath = `/api/learning/courses/${fx.course.id}`;
    const title = `FILE ACTIVITY ${fx.run}`;

    // Instructor creates a file-upload activity through the form.
    await instructor.getByRole("button", { name: "Create activity" }).click();
    const dialog = instructor.getByRole("dialog");
    await dialog.getByLabel("Activity title").fill(title);
    await dialog.getByLabel("Instructions").fill("Upload your answer as a PDF.");
    await dialog
      .getByLabel("Due date (Manila time)")
      .fill(new Date(Date.now() + 86400000 + 8 * 3600000).toISOString().slice(0, 16));
    await dialog.getByLabel("Maximum points").fill("50");
    await dialog.getByLabel("Submission type").selectOption({ label: "File upload" });
    await dialog.getByRole("button", { name: "Save activity" }).click();
    await expect(instructor.getByText("Activity created.", { exact: true })).toBeVisible();
    await expect(instructor.getByText("Submit: File upload")).toBeVisible();

    // Extra activities for the API negatives and the client-side rejection.
    const staff = (await fx.open(fx.instructor)).request;
    const textId = await createActivity(staff, fx.course.id, {
      title: `TEXT ACTIVITY ${fx.run}`,
      submission_type: "text",
    });
    const bothId = await createActivity(staff, fx.course.id, {
      title: `BOTH ACTIVITY ${fx.run}`,
      submission_type: "both",
    });
    const fileId = await createActivity(staff, fx.course.id, {
      title: `SECOND FILE ACTIVITY ${fx.run}`,
      submission_type: "file",
    });
    const rejectTitle = `REJECT FILE ${fx.run}`;
    await createActivity(staff, fx.course.id, { title: rejectTitle, submission_type: "file" });
    const course = await (await instructor.request.get(coursePath)).json();
    const activityId = course.activities.find((row: { title: string }) => row.title === title)
      .id as string;
    const activityPath = `${coursePath}/activities/${activityId}`;

    // Student attaches a PDF and submits.
    await student.reload();
    await student.getByRole("button", { name: "View course" }).click();
    await student.getByRole("button", { name: "Activities", exact: true }).click();
    const open = (name: string) =>
      student
        .locator(".learning-row")
        // Anchor the title: "FILE ACTIVITY x" is also a substring of "SECOND FILE ACTIVITY x".
        .filter({ hasText: new RegExp(`(^|[^A-Z ])${name}`) })
        .getByRole("button", { name: "Open activity" })
        .click();

    // A disallowed file is rejected in the browser with no upload-url request.
    const uploadRequests: string[] = [];
    student.on("request", (request) => {
      if (request.url().includes("/upload-url")) uploadRequests.push(request.url());
    });
    await open(rejectTitle);
    await student.getByLabel("Attach file").setInputFiles({
      name: "virus.exe",
      mimeType: "application/x-msdownload",
      buffer: Buffer.from("MZ"),
    });
    await expect(student.getByRole("alert")).toContainText("Unsupported file type");
    student.once("dialog", (confirm) => confirm.accept());
    await student.getByRole("button", { name: "Submit response" }).click();
    await expect(student.getByRole("alert")).toContainText("Unsupported file type");
    expect(uploadRequests).toHaveLength(0);
    await student.getByRole("button", { name: "Back to activities" }).click();

    await open(title);
    await student.getByLabel("Attach file").setInputFiles(pdf);
    student.once("dialog", (confirm) => confirm.accept());
    await student.getByRole("button", { name: "Submit response" }).click();
    await expect(student.getByText("Response submitted.", { exact: true })).toBeVisible({
      timeout: 60000,
    });
    await expect(student.getByText("answer.pdf", { exact: false }).first()).toBeVisible();
    const downloadButton = student.getByRole("button", { name: "Download answer.pdf" });
    await expect(downloadButton).toBeVisible();
    expect(uploadRequests.length).toBeGreaterThan(0);

    // Student download goes to a signed Supabase URL serving the same bytes.
    const [fileResponse, download] = await Promise.all([
      student.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          /\/submissions\/[^/]+\/file$/.test(response.url()),
      ),
      student.waitForEvent("download"),
      downloadButton.click(),
    ]);
    expect(fileResponse.status()).toBe(200);
    const signed = (await fileResponse.json()) as { url: string; file_name: string };
    expect(signed.file_name).toBe("answer.pdf");
    expect(signed.url).toContain("/storage/v1/object/sign/submissions/");
    expect(download.url()).toContain("/storage/v1/object/sign/submissions/");
    const fetched = await student.request.get(signed.url);
    expect(fetched.status()).toBe(200);
    expect((await fetched.body()).subarray(0, 8).toString()).toBe("%PDF-1.4");

    // The instructor sees the file in the review panel and can get a download URL.
    await instructor.reload();
    await instructor.getByLabel("Select activity", { exact: true }).selectOption({ label: title });
    await instructor.locator("summary").filter({ hasText: fx.student.name }).click();
    await expect(instructor.getByText("answer.pdf", { exact: false }).first()).toBeVisible();
    await expect(instructor.getByRole("button", { name: "Download answer.pdf" })).toBeVisible();
    const submission = (await (await instructor.request.get(coursePath)).json()).submissions.find(
      (row: { activity_id: string }) => row.activity_id === activityId,
    );
    const filePath = `${activityPath}/submissions/${submission.submission_id}/file`;
    const staffDownload = await instructor.request.get(filePath);
    expect(staffDownload.status()).toBe(200);
    expect((await staffDownload.json()).url).toContain("/storage/v1/object/sign/submissions/");

    // Other roles and other students cannot download it.
    expect((await peer.request.get(filePath)).status()).toBe(404);
    expect((await fx.api.get(filePath)).status()).toBe(403);

    // A second submission to the same activity is refused.
    const duplicate = await student.request.post(`${activityPath}/submit`, {
      headers,
      data: { response: "again" },
    });
    expect(duplicate.status()).toBe(400);

    // API negatives.
    const own = (activity: string, name = "x.pdf") =>
      `${fx.course.id}/${activity}/${fx.student.id}/${randomUUID()}-${name}`.toLowerCase();
    const upload = (activity: string, data: object) =>
      student.request.post(`${coursePath}/activities/${activity}/upload-url`, { headers, data });
    const submit = (activity: string, data: object) =>
      student.request.post(`${coursePath}/activities/${activity}/submit`, { headers, data });
    const meta = { file_name: "x.pdf", file_size: 100, file_type: "application/pdf" };
    const file = (path: string) => ({ path, name: "x.pdf", size: 100, type: "application/pdf" });

    expect((await upload(textId, meta)).status()).toBe(400);
    expect(
      (await upload(fileId, { ...meta, file_type: "application/x-msdownload" })).status(),
    ).toBe(400);
    expect((await upload(fileId, { ...meta, file_size: 20971521 })).status()).toBe(400);
    expect((await upload(fileId, { ...meta, extra: 1 })).status()).toBe(400);
    expect(
      (
        await peer.request.post(`${coursePath}/activities/${fileId}/upload-url`, {
          headers,
          data: meta,
        })
      ).status(),
    ).toBe(404);

    const foreign = `${fx.course.id}/${fileId}/${fx.peer.id}/${randomUUID()}-x.pdf`.toLowerCase();
    expect((await submit(fileId, { file: file(foreign) })).status()).toBe(400);
    expect((await submit(fileId, { file: file(own(fileId)) })).status()).toBe(400);
    expect((await submit(textId, { file: file(own(textId)) })).status()).toBe(400);
    expect((await submit(bothId, { response: "text only" })).status()).toBe(400);
    expect((await submit(fileId, { response: "text only" })).status()).toBe(400);
    expect((await submit(fileId, {})).status()).toBe(400);
  } finally {
    // Uploaded objects stay in the private "submissions" bucket under this course's path.
    await fx.cleanup();
  }
});
