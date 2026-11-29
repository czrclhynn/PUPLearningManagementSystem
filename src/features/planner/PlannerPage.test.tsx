import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { PlannerPage } from "./PlannerPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const task = (id: string, title: string, position: number, done = false) => ({
  id,
  course_id: null,
  course_code: null,
  title,
  due_date: null,
  done,
  position,
  created_at: "2026-03-01T00:00:00.000Z",
  updated_at: "2026-03-01T00:00:00.000Z",
});
const feed = {
  tasks: [
    task("t1", "Read chapter 1", 0),
    task("t2", "Write report", 1),
    task("t3", "Quiz prep", 2),
  ],
  deadlines: [
    {
      activity_id: "a1",
      course_id: "c1",
      course_code: "COMP 018",
      title: "Lab 2",
      due_date: "2026-03-20T04:00:00.000Z",
      submitted: true,
    },
  ],
  courses: [{ id: "c1", code: "COMP 018", title: "Database Administration" }],
};

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockImplementation(async (_path, options) =>
    options?.method ? undefined : structuredClone(feed),
  );
});

describe("PlannerPage", () => {
  it("renders tasks, progress and student deadlines", async () => {
    render(<PlannerPage role="Student" onOpenCourse={vi.fn()} onSessionExpired={vi.fn()} />);

    expect(await screen.findByText("Read chapter 1")).toBeVisible();
    expect(screen.getByText("0 / 3")).toBeVisible();
    expect(screen.getByRole("button", { name: /Lab 2/ })).toHaveTextContent("Submitted");
  });

  it("sends the full id list to PUT /planner/order when moving a task", async () => {
    const user = userEvent.setup();
    render(<PlannerPage role="Student" onOpenCourse={vi.fn()} onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Move Write report up" }));

    expect(apiMock).toHaveBeenCalledWith("/planner/order", {
      method: "PUT",
      body: { ids: ["t2", "t1", "t3"] },
    });
  });

  it("disables moving the first task up and the last task down", async () => {
    render(<PlannerPage role="Student" onOpenCourse={vi.fn()} onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "Move Read chapter 1 up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Quiz prep down" })).toBeDisabled();
  });

  it("adds a task with POST /planner", async () => {
    const user = userEvent.setup();
    render(<PlannerPage role="Student" onOpenCourse={vi.fn()} onSessionExpired={vi.fn()} />);

    await user.type(await screen.findByLabelText("Task"), "Review notes");
    await user.selectOptions(screen.getByLabelText("Course"), "c1");
    await user.click(screen.getByRole("button", { name: "Add task" }));

    expect(apiMock).toHaveBeenCalledWith("/planner", {
      method: "POST",
      body: { title: "Review notes", course_id: "c1" },
    });
  });

  it("shows an error state when the planner cannot load", async () => {
    apiMock.mockRejectedValue(new ApiError(500, "Planner unavailable."));
    render(<PlannerPage role="Student" onOpenCourse={vi.fn()} onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Planner unavailable.");
  });
});
