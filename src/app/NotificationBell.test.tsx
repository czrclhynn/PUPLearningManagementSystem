import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { toast } from "../components/ui/Toast";
import { NotificationBell } from "./NotificationBell";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  api: vi.fn(),
}));
vi.mock("../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const now = Date.now();
const notifications = [
  {
    id: "n1",
    kind: "grade",
    title: "Grade posted",
    body: "Quiz 1 was graded.",
    link: "/grades",
    created_at: new Date(now - 5 * 60_000).toISOString(),
    read_at: null,
  },
  {
    id: "n2",
    kind: "announcement",
    title: "New announcement",
    body: "Midterm schedule",
    link: null,
    created_at: new Date(now - 3_600_000).toISOString(),
    read_at: null,
  },
];

beforeEach(() => {
  apiMock.mockReset();
  vi.mocked(toast).mockReset();
  apiMock.mockImplementation(async (_path, options) =>
    options?.method ? undefined : { notifications: structuredClone(notifications), unread: 2 },
  );
});

describe("NotificationBell", () => {
  it("exposes the unread count in the button's accessible name", async () => {
    render(<NotificationBell page="dashboard" onNavigate={vi.fn()} />);

    expect(
      await screen.findByRole("button", { name: "Notifications, 2 unread" }),
    ).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledWith("/notifications", expect.anything());
  });

  it("lists notifications and marks them all read with POST /notifications/read-all", async () => {
    const user = userEvent.setup();
    render(<NotificationBell page="dashboard" onNavigate={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Notifications, 2 unread" }));
    expect(await screen.findByText("Grade posted")).toBeVisible();
    expect(screen.getByText("5 min ago")).toBeVisible();

    await user.click(screen.getByRole("button", { name: /mark all as read/i }));

    expect(apiMock).toHaveBeenCalledWith("/notifications/read-all", { method: "POST" });
    expect(await screen.findByRole("button", { name: "Notifications, 0 unread" })).toBeVisible();
    expect(screen.getByRole("button", { name: /mark all as read/i })).toBeDisabled();
  });

  it("marks one notification read and navigates to its in-app link", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    render(<NotificationBell page="dashboard" onNavigate={onNavigate} />);

    await user.click(await screen.findByRole("button", { name: "Notifications, 2 unread" }));
    await user.click(await screen.findByRole("button", { name: /Grade posted/ }));

    expect(apiMock).toHaveBeenCalledWith("/notifications/n1/read", { method: "POST" });
    expect(onNavigate).toHaveBeenCalledWith("grades", undefined, undefined);
  });

  it("shows an error state when notifications fail to load", async () => {
    const user = userEvent.setup();
    apiMock.mockRejectedValue(new ApiError(500, "down"));
    render(<NotificationBell page="dashboard" onNavigate={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: /^Notifications/ }));

    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toHaveTextContent("Could not load notifications."));
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});
