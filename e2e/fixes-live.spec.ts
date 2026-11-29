import { expect, test } from "@playwright/test";
import { createActivity, createFixture, headers, live } from "./live-helpers";

test("quick fixes: health, materials page, inactive filter, toasts, layout", async ({
  browser,
}, info) => {
  test.skip(!live || info.project.name !== "desktop", "Requires a running LMS and Supabase.");
  test.setTimeout(240000);
  const fx = await createFixture(browser, info.project.use.baseURL!, "Fixes");
  try {
    // B2: health check reports the API's own TLS connection.
    expect(await (await fx.api.get("/api/health/database")).json()).toEqual({
      status: "ok",
      ssl: true,
    });

    const teacher = await fx.open(fx.instructor);
    await createActivity(teacher.request, fx.course.id, {
      title: "MATERIAL ACTIVITY",
      material_url: "https://example.com/reading.pdf",
    });
    await createActivity(teacher.request, fx.course.id, { title: "NO MATERIAL ACTIVITY" });

    // B4: Learning Materials is a real page listing links across courses.
    const student = await fx.open(fx.student);
    await student.getByRole("button", { name: "Learning Materials" }).click();
    await expect(student).toHaveURL(/\/materials$/);
    await expect(
      student.getByRole("heading", { name: "Learning Materials", level: 1 }),
    ).toBeVisible();
    await expect(student.getByText("MATERIAL ACTIVITY", { exact: true })).toBeVisible();
    await expect(student.getByText("NO MATERIAL ACTIVITY", { exact: true })).toHaveCount(0);
    await expect(student.getByRole("link", { name: /Open material/ })).toHaveAttribute(
      "href",
      "https://example.com/reading.pdf",
    );
    await student.getByRole("button", { name: "View course" }).click();
    await expect(student).toHaveURL(/\/course\?id=.*tab=materials/);

    // B8: course cards have a coloured cover.
    await student.getByRole("button", { name: "My Courses", exact: true }).click();
    const cover = student.locator(".course-cover").first();
    const background = await cover.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(background).not.toBe("rgba(0, 0, 0, 0)");
    expect(background).not.toBe("rgb(255, 255, 255)");

    // B7: the footer shows the current term (Phase 4) or, without one, the computed academic year.
    const now = new Date();
    const start = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
    const current = await (await student.request.get("/api/terms/current")).json();
    await expect(student.locator(".app-footer")).toContainText(
      current?.name ?? `${start}–${start + 1}`,
    );

    // B10: Settings and Help remain reachable in the sidebar on a short laptop screen.
    await student.setViewportSize({ width: 1280, height: 640 });
    const help = student.locator(".sidebar").getByRole("button", { name: "Help & Support" });
    await help.scrollIntoViewIfNeeded();
    await expect(help).toBeInViewport();
    await student.setViewportSize({ width: 1280, height: 720 });

    // Student cannot open staff pages through the URL.
    await student.goto("/admin");
    await expect(student).toHaveURL(/\/dashboard$/);

    // B9 + B5: inactive records are hidden by default and saves show a toast.
    const admin = fx.admin;
    await admin.reload();
    await admin.getByRole("button", { name: "Enrollments", exact: true }).click();
    await admin.getByLabel("Filter by course").selectOption(fx.course.id);
    const row = admin.getByRole("button", {
      name: `Manage enrollment for ${fx.student.name} in ${fx.course.code}`,
    });
    await row.click();
    await admin
      .getByRole("dialog")
      .getByRole("button", { name: "Deactivate", exact: true })
      .click();
    await expect(admin.locator(".toast")).toContainText("Enrollment deactivated.");
    await expect(row).toHaveCount(0);
    await admin.getByLabel("Show inactive records").check();
    await expect(row).toBeVisible();
    await row.click();
    await admin
      .getByRole("dialog")
      .getByRole("button", { name: "Reactivate", exact: true })
      .click();
    await expect(admin.locator(".toast").last()).toContainText("Enrollment reactivated.");

    await admin.getByRole("button", { name: "User Management", exact: true }).click();
    await admin.getByLabel("Show inactive records").uncheck();
    const inactiveCount = await admin
      .locator(".admin-record")
      .filter({ hasText: "Inactive" })
      .count();
    expect(inactiveCount).toBe(0);

    // Writes without the verification header are refused.
    const forged = await fx.api.post("/api/admin/enrollments", {
      data: { student_id: fx.peer.id, course_id: fx.course.id },
    });
    expect(forged.status()).toBe(403);
    const real = await fx.api.post("/api/admin/enrollments", {
      headers,
      data: { student_id: fx.peer.id, course_id: fx.course.id },
    });
    expect(real.status()).toBe(201);
  } finally {
    await fx.cleanup();
  }
});
