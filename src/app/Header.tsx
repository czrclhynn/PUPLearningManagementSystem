import { useEffect, useState } from "react";
import { Bell, ChevronDown, LogOut, Menu, Moon, Search, Settings, Sun, User } from "lucide-react";
import { initials, type Page } from "./navigation";
import { api, type SessionUser } from "./api";

export function Header({
  title,
  page,
  onMenu,
  onNavigate,
  user,
  onLogout,
  signingOut,
  theme,
  onThemeToggle,
}: {
  title: string;
  page: Page;
  onMenu: () => void;
  onNavigate: (p: Page) => void;
  user: SessionUser;
  onLogout: () => void;
  signingOut: boolean;
  theme: "light" | "dark";
  onThemeToggle: () => void;
}) {
  const [unread, setUnread] = useState(0);
  const [profile, setProfile] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      api<{ unread: number }>("/announcements/unread-count", { signal: controller.signal })
        .then((result) => setUnread(result.unread))
        .catch(() => undefined);
    void load();
    window.addEventListener("lms-announcements-changed", load);
    return () => {
      controller.abort();
      window.removeEventListener("lms-announcements-changed", load);
    };
  }, [page]);
  return (
    <header className="topbar">
      <div className="topbar-title">
        <button className="menu-button icon-btn" onClick={onMenu} aria-label="Open navigation">
          <Menu size={21} />
        </button>
        <div>
          <span>PUP Learning Portal</span>
          <h2>{title}</h2>
        </div>
      </div>
      <div className="topbar-actions">
        <div className="global-search">
          <Search size={18} />
          <input placeholder="Search courses, materials..." />
        </div>
        <button
          className="icon-btn theme-toggle"
          onClick={onThemeToggle}
          aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
          title={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
        >
          {theme === "light" ? <Moon size={19} /> : <Sun size={19} />}
        </button>
        <div className="relative">
          <button
            className="icon-btn notification-button"
            aria-label={`Notifications, ${unread} unread`}
            onClick={() => {
              onNavigate("announcements");
              setProfile(false);
            }}
          >
            <Bell size={20} />
            {unread > 0 && <span aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
          </button>
        </div>
        <div className="relative">
          <button className="profile-trigger" onClick={() => setProfile(!profile)}>
            <div className="avatar small">{initials(user.name)}</div>
            <span>
              <strong>{user.name}</strong>
              <small>{user.role} account</small>
            </span>
            <ChevronDown size={15} />
          </button>
          {profile && (
            <div className="popover profile-popover">
              <span className="menu-label">{user.role.toUpperCase()} ACCOUNT</span>
              <button
                type="button"
                onClick={() => {
                  onNavigate("settings");
                  setProfile(false);
                }}
              >
                <User size={17} /> My profile
              </button>
              <button
                type="button"
                onClick={() => {
                  onNavigate("settings");
                  setProfile(false);
                }}
              >
                <Settings size={17} /> Account settings
              </button>
              <button className="danger" onClick={onLogout} disabled={signingOut}>
                <LogOut size={17} /> {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
