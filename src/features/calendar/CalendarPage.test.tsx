import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../app/api";
import { CalendarPage } from "./CalendarPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
// 2026-03-15 12:00 in Manila. Only Date is faked so promises and user-event keep working.
const NOW = new Date("2026-03-15T04:00:00.000Z");
const deadline = {
  id: "act-1",
  source: "activity" as const,
  kind: "deadline" as const,
  title: "Midterm Project",
  starts_at: "2026-03-16T02:00:00.000Z",
  ends_at: null,
  notes: null,
  course_id: "c1",
  course_code: "COMP 018",
  activity_id: "act-1",
  submitted: false,
};
const personal = {
  ...deadline,
  id: "ev-1",
  source: "personal" as const,
  kind: "study" as const,
  title: "Study OOP",
  starts_at: "2026-03-17T01:00:00.000Z",
  course_code: null,
  course_id: null,
  activity_id: null,
  submitted: null,
};
const feed = {
  items: [deadline, personal],
  courses: [{ id: "c1", code: "COMP 018", title: "Database Administration" }],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  apiMock.mockReset();
  apiMock.mockImplementation(async (_path, options) => (options?.method ? undefined : feed));
});
afterEach(() => vi.useRealTimers());

describe("CalendarPage", () => {
  it("requests the visible month range as ISO from/to instants", async () => {
    render(<CalendarPage onOpenDeadline={vi.fn()} onSessionExpired={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "March 2026" })).toBeVisible();
    const path = apiMock.mock.calls[0]![0];
    expect(path.startsWith("/calendar?")).toBe(true);
    const params = new URL(path, "http://x").searchParams;
    // Sun 1 Mar to Sun 5 Apr (35 days), as Manila midnights.
    expect(params.get("from")).toBe("2026-02-28T16:00:00.000Z");
    expect(params.get("to")).toBe("2026-04-04T16:00:00.000Z");
  });

  it("renders deadlines and personal events differently and opens deadlines", async () => {
    const user = userEvent.setup();
    const onOpenDeadline = vi.fn();
    render(<CalendarPage onOpenDeadline={onOpenDeadline} onSessionExpired={vi.fn()} />);

    const deadlineChip = await screen.findByRole("button", { name: /Midterm Project/ });
    const personalChip = screen.getByRole("button", { name: /Study OOP/ });
    expect(deadlineChip).toHaveClass("deadline");
    expect(deadlineChip).toHaveTextContent("COMP 018");
    expect(personalChip).toHaveClass("personal");

    await user.click(deadlineChip);
    expect(onOpenDeadline).toHaveBeenCalledWith(deadline);

    await user.click(personalChip);
    expect(screen.getByRole("heading", { name: "Edit event" })).toBeVisible();
    expect(screen.getByLabelText("Event title")).toHaveValue("Study OOP");
  });

  it("saves a new event with ISO timestamps", async () => {
    const user = userEvent.setup();
    render(<CalendarPage onOpenDeadline={vi.fn()} onSessionExpired={vi.fn()} />);
    await screen.findByRole("button", { name: /Study OOP/ });

    await user.click(screen.getByRole("button", { name: /add study event/i }));
    await user.type(screen.getByLabelText("Event title"), "Group study");
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2026-03-20T14:00" } });
    fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "2026-03-20T15:30" } });
    await user.click(screen.getByRole("button", { name: "Save event" }));

    expect(apiMock).toHaveBeenCalledWith("/calendar/events", {
      method: "POST",
      body: {
        title: "Group study",
        starts_at: new Date("2026-03-20T14:00:00+08:00").toISOString(),
        ends_at: new Date("2026-03-20T15:30:00+08:00").toISOString(),
        kind: "study",
      },
    });
    expect(new Date("2026-03-20T14:00:00+08:00").toISOString()).toBe("2026-03-20T06:00:00.000Z");
  });

  it("does not send an event that ends before it starts", async () => {
    const user = userEvent.setup();
    render(<CalendarPage onOpenDeadline={vi.fn()} onSessionExpired={vi.fn()} />);
    await screen.findByRole("button", { name: /Study OOP/ });

    await user.click(screen.getByRole("button", { name: /add study event/i }));
    await user.type(screen.getByLabelText("Event title"), "Backwards");
    fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "2026-03-15T08:00" } });
    await user.click(screen.getByRole("button", { name: "Save event" }));

    expect(apiMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it("shows an error when the calendar fails to load", async () => {
    apiMock.mockRejectedValue(new ApiError(500, "Calendar unavailable."));
    render(<CalendarPage onOpenDeadline={vi.fn()} onSessionExpired={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Calendar unavailable."),
    );
  });
});
