import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { DiscussionsPage } from "./DiscussionsPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const thread = (overrides: Record<string, unknown> = {}) => ({
  id: "t1",
  course_id: "c1",
  course_code: "COMP 018",
  author_id: "u2",
  author_name: "Mia Santos",
  author_role: "Instructor",
  title: "Exam coverage",
  body: "What will the exam cover?",
  pinned: false,
  locked: true,
  status: "Active",
  reply_count: 1,
  created_at: "2026-03-01T00:00:00.000Z",
  updated_at: "2026-03-01T00:00:00.000Z",
  last_activity_at: "2026-03-02T00:00:00.000Z",
  can_edit: false,
  can_moderate: false,
  ...overrides,
});
const reply = {
  id: "r1",
  author_id: "u3",
  author_name: "Ana Cruz",
  author_role: "Student",
  body: "Chapters 1 to 4.",
  status: "Active",
  created_at: "2026-03-02T00:00:00.000Z",
  updated_at: "2026-03-02T00:00:00.000Z",
  can_edit: false,
};
const courses = [{ id: "c1", code: "COMP 018", title: "Database Administration" }];

function route(canModerate: boolean) {
  apiMock.mockImplementation(async (path, options) => {
    if (options?.method) return undefined;
    if (path === "/discussions/t1")
      return { thread: thread({ can_moderate: canModerate }), replies: [reply] };
    return { threads: [thread({ can_moderate: canModerate })], courses };
  });
}

beforeEach(() => apiMock.mockReset());

describe("DiscussionsPage", () => {
  it("lists threads with their reply counts", async () => {
    route(false);
    render(<DiscussionsPage role="Student" onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Exam coverage" })).toBeVisible();
    expect(screen.getByText(/1 reply/)).toBeVisible();
    expect(screen.getByRole("button", { name: /new thread/i })).toBeEnabled();
  });

  it("is read-only for administrators and hides the composer", async () => {
    route(true);
    const user = userEvent.setup();
    render(<DiscussionsPage role="Administrator" onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "View thread" }));

    expect(await screen.findByText("Chapters 1 to 4.")).toBeVisible();
    expect(screen.getAllByText(/read-only access/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole("textbox", { name: "Your reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Post reply" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /back to discussions/i }));
    expect(screen.queryByRole("button", { name: /new thread/i })).toBeNull();
  });

  it("hides the reply box on a locked thread for non-moderators", async () => {
    route(false);
    const user = userEvent.setup();
    render(<DiscussionsPage role="Student" onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "View thread" }));

    expect(await screen.findByText("This thread is locked.")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Your reply" })).toBeNull();
  });

  it("lets moderators reply to a locked thread with POST /replies", async () => {
    route(true);
    const user = userEvent.setup();
    render(<DiscussionsPage role="Instructor" onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "View thread" }));
    await user.type(await screen.findByRole("textbox", { name: "Your reply" }), "Chapters 1-5.");
    await user.click(screen.getByRole("button", { name: "Post reply" }));

    expect(apiMock).toHaveBeenCalledWith("/discussions/t1/replies", {
      method: "POST",
      body: { body: "Chapters 1-5." },
    });
  });

  it("shows an error when discussions cannot load", async () => {
    apiMock.mockRejectedValueOnce(new ApiError(500, "Discussions unavailable."));
    render(<DiscussionsPage role="Student" onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Discussions unavailable.");
  });
});
