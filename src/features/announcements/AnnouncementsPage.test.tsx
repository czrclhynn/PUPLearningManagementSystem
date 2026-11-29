import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { toast } from "../../components/ui/Toast";
import { AnnouncementsPage, type Announcement } from "./AnnouncementsPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const item = (overrides: Partial<Announcement>): Announcement => ({
  id: "a1",
  course_id: "c1",
  course_code: "COMP 018",
  course_title: "Database Administration",
  author_id: "u1",
  author_name: "Mia Santos",
  title: "Midterm schedule",
  body: "The midterm is on Friday.",
  pinned: false,
  status: "Active",
  created_at: "2026-03-10T02:00:00.000Z",
  updated_at: "2026-03-10T02:00:00.000Z",
  read: false,
  can_edit: false,
  ...overrides,
});
const feed = {
  announcements: [
    item({}),
    item({
      id: "a2",
      course_id: null,
      course_code: null,
      title: "Enrollment reminder",
      read: true,
    }),
  ],
  unread: 1,
  courses: [{ id: "c1", code: "COMP 018", title: "Database Administration" }],
  canPostGlobal: false,
};

beforeEach(() => {
  apiMock.mockReset();
  vi.mocked(toast).mockReset();
  apiMock.mockImplementation(async (_path, options) =>
    options?.method ? undefined : structuredClone(feed),
  );
});

describe("AnnouncementsPage", () => {
  it("renders announcements from the feed and hides the composer for students", async () => {
    render(<AnnouncementsPage role="Student" onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Midterm schedule" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Enrollment reminder" })).toBeVisible();
    expect(screen.getByText("University-wide", { selector: "span" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "New announcement" })).toBeNull();
    expect(apiMock).toHaveBeenCalledWith("/announcements", expect.anything());
  });

  it("posts read-all when Mark all as read is clicked", async () => {
    const user = userEvent.setup();
    render(<AnnouncementsPage role="Student" onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: /mark all as read/i }));

    expect(apiMock).toHaveBeenCalledWith("/announcements/read-all", { method: "POST" });
    await waitFor(() => expect(toast).toHaveBeenCalledWith("All marked as read."));
  });

  it("lets staff post an announcement with course_id, title and body", async () => {
    const user = userEvent.setup();
    render(<AnnouncementsPage role="Instructor" onSessionExpired={vi.fn()} />);

    await user.type(await screen.findByLabelText("Title"), "  Quiz moved ");
    await user.type(screen.getByLabelText("Message"), "Now on Monday.");
    await user.click(screen.getByRole("button", { name: "Post announcement" }));

    expect(apiMock).toHaveBeenCalledWith("/announcements", {
      method: "POST",
      body: { course_id: "c1", title: "Quiz moved", body: "Now on Monday.", pinned: false },
    });
  });

  it("shows an error with a retry when the feed fails to load", async () => {
    const user = userEvent.setup();
    apiMock.mockRejectedValueOnce(new ApiError(500, "Announcements are down."));
    render(<AnnouncementsPage role="Student" onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Announcements are down.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Midterm schedule" })).toBeVisible();
  });
});
