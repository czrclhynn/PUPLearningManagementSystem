import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { GradebookPage } from "./GradebookPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const book = {
  course: { id: "c1", code: "COMP 018", title: "Database Administration" },
  categories: [
    { id: "k1", name: "Quizzes", weight_percent: "60", position: 0, activity_count: 1 },
    { id: "k2", name: "Exams", weight_percent: "40", position: 1, activity_count: 0 },
  ],
  activities: [
    {
      id: "a1",
      title: "Quiz 1",
      kind: "quiz",
      max_points: "10",
      category_id: "k1",
      status: "Active",
      due_date: null,
    },
  ],
  students: [
    {
      id: "s1",
      name: "Ana Cruz",
      grades: { a1: { score: null, submission_status: "Submitted", graded_at: null } },
      categories: [
        { category_id: "k1", name: "Quizzes", weight_percent: "60", percent: "88.50" },
        { category_id: "k2", name: "Exams", weight_percent: "40", percent: null },
      ],
      course_percent: "91.75",
      rounded_percent: "92",
      grade_point: "1.75",
      grade_label: "Good",
    },
  ],
  warnings: [],
};

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockImplementation(async (path, options) => {
    if (options?.method) return undefined;
    if (path === "/learning/")
      return { courses: [{ id: "c1", course_code: "COMP 018", course_name: "Database Admin" }] };
    if (path === "/gradebook/courses/c1") return structuredClone(book);
    throw new Error(`unexpected ${path}`);
  });
});

describe("GradebookPage", () => {
  it("renders the course percentage and PUP grade strings", async () => {
    render(<GradebookPage onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("row", { name: /Ana Cruz/ })).toBeVisible();
    expect(screen.getByText("92%")).toBeVisible();
    expect(screen.getByText("1.75 · Good")).toBeVisible();
    expect(screen.getByText("88.50%")).toBeVisible();
    expect(screen.getByText("—%".replace("%", ""), { selector: "td" })).toBeVisible();
  });

  it("saves an inline score with PUT /gradebook/courses/:id/grades on blur", async () => {
    const user = userEvent.setup();
    render(<GradebookPage onSessionExpired={vi.fn()} />);

    await user.type(await screen.findByLabelText("Score for Ana Cruz on Quiz 1"), "8.5");
    await user.tab();

    expect(apiMock).toHaveBeenCalledWith("/gradebook/courses/c1/grades", {
      method: "PUT",
      body: { student_id: "s1", activity_id: "a1", score: 8.5 },
    });
  });

  it("rejects a score above the maximum without calling the API", async () => {
    const user = userEvent.setup();
    render(<GradebookPage onSessionExpired={vi.fn()} />);

    const input = await screen.findByLabelText("Score for Ana Cruz on Quiz 1");
    await user.type(input, "11");
    await user.tab();

    expect(apiMock.mock.calls.some(([, options]) => options?.method === "PUT")).toBe(false);
    expect(input).toHaveValue(null);
  });

  it("disables Save categories unless the weights total exactly 100", async () => {
    const user = userEvent.setup();
    render(<GradebookPage onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Manage categories" }));
    expect(screen.getByRole("button", { name: "Save categories" })).toBeEnabled();

    const weights = screen.getAllByLabelText("Weight (%)");
    await user.clear(weights[1]!);
    await user.type(weights[1]!, "50");

    expect(screen.getByRole("button", { name: "Save categories" })).toBeDisabled();
    expect(screen.getByText(/Total: 110%/)).toHaveTextContent("weights must total exactly 100%");
  });

  it("shows an error state when the course list cannot load", async () => {
    apiMock.mockRejectedValue(new ApiError(500, "Gradebook unavailable."));
    render(<GradebookPage onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Gradebook unavailable.");
  });
});
