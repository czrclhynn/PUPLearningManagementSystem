import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { NotesPage } from "./NotesPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const feed = {
  notes: [
    {
      id: "n1",
      course_id: "c1",
      course_code: "COMP 018",
      title: "Normal forms",
      body: "1NF, 2NF, 3NF.",
      bookmarked: false,
      created_at: "2026-03-01T00:00:00.000Z",
      updated_at: "2026-03-02T00:00:00.000Z",
    },
  ],
  courses: [{ id: "c1", code: "COMP 018", title: "Database Administration" }],
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  apiMock.mockReset();
  apiMock.mockImplementation(async (_path, options) => (options?.method ? undefined : feed));
});
afterEach(() => vi.useRealTimers());

const setupUser = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

describe("NotesPage", () => {
  it("renders notes returned by the API", async () => {
    render(<NotesPage onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Normal forms" })).toBeVisible();
    expect(screen.getByText("1NF, 2NF, 3NF.")).toBeVisible();
    expect(apiMock).toHaveBeenCalledWith("/notes", expect.anything());
  });

  it("debounces the search box before requesting ?q=", async () => {
    const user = setupUser();
    render(<NotesPage onSessionExpired={vi.fn()} />);
    await screen.findByRole("heading", { name: "Normal forms" });

    await user.type(screen.getByLabelText("Search notes"), "forms");
    expect(apiMock.mock.calls.some(([path]) => path.includes("q="))).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/notes?q=forms", expect.anything()));
  });

  it("creates a note with POST /notes", async () => {
    const user = setupUser();
    render(<NotesPage onSessionExpired={vi.fn()} />);
    await screen.findByRole("heading", { name: "Normal forms" });

    await user.click(screen.getByRole("button", { name: /new note/i }));
    await user.type(screen.getByLabelText("Note title"), "ER diagrams");
    await user.selectOptions(screen.getByLabelText("Course"), "c1");
    await user.type(screen.getByLabelText("Note body"), "Entities and links");
    await user.click(screen.getByRole("button", { name: "Save note" }));

    expect(apiMock).toHaveBeenCalledWith("/notes", {
      method: "POST",
      body: { title: "ER diagrams", body: "Entities and links", course_id: "c1" },
    });
  });

  it("toggles a bookmark with PATCH and shows an error state on failure", async () => {
    const user = setupUser();
    render(<NotesPage onSessionExpired={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Bookmark note" }));
    expect(apiMock).toHaveBeenCalledWith("/notes/n1", {
      method: "PATCH",
      body: { bookmarked: true },
    });

    apiMock.mockRejectedValue(new ApiError(500, "Notes are unavailable."));
    await user.click(screen.getByRole("button", { name: "Bookmarked" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Notes are unavailable.");
  });
});
