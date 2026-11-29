import { useState, type FormEvent } from "react";
import { toast } from "../../components/ui/Toast";
import { api, ApiError, errorMessage, type SessionUser } from "../../app/api";

type Theme = "light" | "dark";

export function SettingsPage({
  user,
  theme,
  onThemeChange,
  onUserChange,
  onSessionExpired,
}: {
  user: SessionUser;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onUserChange: (user: SessionUser) => void;
  onSessionExpired: () => void;
}) {
  const [name, setName] = useState(user.name);
  const [savingProfile, setSavingProfile] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  function fail(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) {
      onSessionExpired();
      return;
    }
    toast(errorMessage(failure), "error");
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return toast("Enter your full name.", "error");
    setSavingProfile(true);
    try {
      const updated = await api<SessionUser>("/account/profile", {
        method: "PUT",
        body: { name: trimmed },
      });
      onUserChange(updated);
      setName(updated.name);
      toast("Profile saved.");
    } catch (failure) {
      fail(failure);
    } finally {
      setSavingProfile(false);
    }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordError("");
    if (next.length < 12) return setPasswordError("New password must be at least 12 characters.");
    if (next !== confirm) return setPasswordError("New password and confirmation do not match.");
    setSavingPassword(true);
    try {
      await api("/account/password", {
        method: "PUT",
        body: { current_password: current, new_password: next },
      });
      setCurrent("");
      setNext("");
      setConfirm("");
      toast("Password changed. Other sessions were signed out.");
    } catch (failure) {
      // A wrong current password is a 400; a 401 here means the session itself expired.
      if (failure instanceof ApiError && failure.status === 401) return onSessionExpired();
      setPasswordError(errorMessage(failure));
      toast(errorMessage(failure), "error");
    } finally {
      setSavingPassword(false);
    }
  }

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR ACCOUNT</span>
          <h1>Account settings</h1>
          <p>Manage your profile, password, and appearance.</p>
        </div>
      </div>
      <div className="settings-stack">
        <section className="card settings-card" aria-labelledby="settings-profile">
          <h2 id="settings-profile">Profile</h2>
          <form className="learning-form" onSubmit={saveProfile}>
            <label>
              Full name
              <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Email
              <input value={user.email} readOnly />
            </label>
            <div>
              <button className="btn primary" type="submit" disabled={savingProfile}>
                Save profile
              </button>
            </div>
          </form>
        </section>
        <section className="card settings-card" aria-labelledby="settings-password">
          <h2 id="settings-password">Password</h2>
          <form className="learning-form" onSubmit={changePassword}>
            <label>
              Current password
              <input
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </label>
            <label>
              New password
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={next}
                onChange={(e) => setNext(e.target.value)}
              />
            </label>
            <label>
              Confirm new password
              <input
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
            {passwordError && (
              <p className="settings-error" role="alert">
                {passwordError}
              </p>
            )}
            <div>
              <button
                className="btn primary"
                type="submit"
                disabled={savingPassword || !current || !next || !confirm}
              >
                Change password
              </button>
            </div>
          </form>
        </section>
        <section className="card settings-card">
          <fieldset className="settings-themes">
            <legend>
              <h2>Appearance</h2>
            </legend>
            {(["light", "dark"] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="theme"
                  value={value}
                  checked={theme === value}
                  onChange={() => onThemeChange(value)}
                />
                {value === "light" ? "Light" : "Dark"}
              </label>
            ))}
          </fieldset>
        </section>
      </div>
    </div>
  );
}
