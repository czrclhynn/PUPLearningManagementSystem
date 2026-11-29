import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, type SessionUser } from "../../app/api";
import { SettingsPage } from "./SettingsPage";

vi.mock("../../app/api", async (original) => ({
  ...(await original<typeof import("../../app/api")>()),
  api: vi.fn(),
}));
vi.mock("../../components/ui/Toast", () => ({ toast: vi.fn() }));

const apiMock = vi.mocked(api);
const user: SessionUser = {
  id: "u1",
  name: "Ana Cruz",
  email: "ana@example.test",
  role: "Student",
};

function setup(overrides: Partial<Parameters<typeof SettingsPage>[0]> = {}) {
  const props = {
    user,
    theme: "light" as const,
    onThemeChange: vi.fn(),
    onUserChange: vi.fn(),
    onSessionExpired: vi.fn(),
    ...overrides,
  };
  render(<SettingsPage {...props} />);
  return props;
}

beforeEach(() => apiMock.mockReset());

describe("SettingsPage", () => {
  it("saves the profile and reports the updated user", async () => {
    const actor = userEvent.setup();
    apiMock.mockResolvedValue({ ...user, name: "Ana Maria Cruz" });
    const props = setup();

    const name = screen.getByLabelText("Full name");
    await actor.clear(name);
    await actor.type(name, "  Ana Maria Cruz ");
    await actor.click(screen.getByRole("button", { name: "Save profile" }));

    expect(apiMock).toHaveBeenCalledWith("/account/profile", {
      method: "PUT",
      body: { name: "Ana Maria Cruz" },
    });
    expect(props.onUserChange).toHaveBeenCalledWith({ ...user, name: "Ana Maria Cruz" });
    expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
  });

  it("blocks the request when the new passwords do not match", async () => {
    const actor = userEvent.setup();
    setup();

    await actor.type(screen.getByLabelText("Current password"), "old-password-1");
    await actor.type(screen.getByLabelText("New password"), "brand-new-password-1");
    await actor.type(screen.getByLabelText("Confirm new password"), "brand-new-password-2");
    await actor.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("sends the password change and surfaces a server rejection", async () => {
    const actor = userEvent.setup();
    apiMock.mockRejectedValueOnce(new ApiError(400, "Current password is incorrect."));
    setup();

    await actor.type(screen.getByLabelText("Current password"), "wrong-password");
    await actor.type(screen.getByLabelText("New password"), "brand-new-password-1");
    await actor.type(screen.getByLabelText("Confirm new password"), "brand-new-password-1");
    await actor.click(screen.getByRole("button", { name: "Change password" }));

    expect(apiMock).toHaveBeenCalledWith("/account/password", {
      method: "PUT",
      body: { current_password: "wrong-password", new_password: "brand-new-password-1" },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Current password is incorrect.");
  });

  it("calls the theme setter when a theme radio is chosen", async () => {
    const actor = userEvent.setup();
    const props = setup();

    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
    await actor.click(screen.getByRole("radio", { name: "Dark" }));

    expect(props.onThemeChange).toHaveBeenCalledWith("dark");
  });
});
