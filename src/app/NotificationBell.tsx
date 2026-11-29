import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Check } from "lucide-react";
import { toast } from "../components/ui/Toast";
import { api, errorMessage } from "./api";
import { titles, type Page } from "./navigation";

type Notification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  created_at: string;
  read_at: string | null;
};
type Feed = { notifications: Notification[]; unread: number };
export type NavigateFn = (page: Page, tab?: string, id?: string) => void;

const base = new URL(import.meta.env.BASE_URL, window.location.origin).pathname;

function relativeTime(value: string, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(value).toLocaleDateString("en-PH", { dateStyle: "medium" });
}

/** Resolves an in-app notification link to a page, or null for anything else. */
function resolveLink(link: string) {
  try {
    const url = new URL(link, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    const segment = url.pathname.startsWith(base)
      ? url.pathname.slice(base.length).replace(/\/$/, "")
      : url.pathname.replace(/^\/|\/$/g, "");
    if (!Object.prototype.hasOwnProperty.call(titles, segment)) return null;
    return {
      page: segment as Page,
      tab: url.searchParams.get("tab") ?? undefined,
      id: url.searchParams.get("id") ?? undefined,
    };
  } catch {
    return null;
  }
}

export function NotificationBell({ page, onNavigate }: { page: Page; onNavigate: NavigateFn }) {
  const [feed, setFeed] = useState<Feed>({ notifications: [], unread: 0 });
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const load = useCallback((signal?: AbortSignal) => {
    return api<Feed>("/notifications", { signal })
      .then((result) => {
        setFeed(result);
        setLoaded(true);
        setFailed(false);
      })
      .catch(() => {
        if (!signal?.aborted) setFailed(true);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refetch = () => void load(controller.signal);
    refetch();
    const interval = window.setInterval(() => {
      if (!document.hidden) refetch();
    }, 60000);
    window.addEventListener("lms-announcements-changed", refetch);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("lms-announcements-changed", refetch);
    };
  }, [page, load]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  function markLocally(ids: "all" | string) {
    const stamp = new Date().toISOString();
    setFeed((current) => {
      const notifications = current.notifications.map((item) =>
        (ids === "all" || item.id === ids) && !item.read_at ? { ...item, read_at: stamp } : item,
      );
      return { notifications, unread: notifications.filter((item) => !item.read_at).length };
    });
  }

  async function markRead(path: string, ids: "all" | string) {
    markLocally(ids);
    try {
      await api(path, { method: "POST" });
      window.dispatchEvent(new CustomEvent("lms-notifications-changed"));
    } catch (failure) {
      toast(errorMessage(failure), "error");
      void load();
    }
  }

  function openItem(item: Notification) {
    if (!item.read_at) void markRead(`/notifications/${item.id}/read`, item.id);
    const target = item.link ? resolveLink(item.link) : null;
    setOpen(false);
    if (target) onNavigate(target.page, target.tab, target.id);
  }

  return (
    <div
      className="relative"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        className="icon-btn notification-button"
        aria-label={`Notifications, ${feed.unread} unread`}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
      >
        <Bell size={20} />
        {feed.unread > 0 && (
          <span aria-hidden="true">{feed.unread > 99 ? "99+" : feed.unread}</span>
        )}
      </button>
      {open && (
        <div className="popover notification-panel" role="region" aria-label="Notifications">
          <div className="popover-head">
            <div>
              <strong>Notifications</strong>
              <span>{feed.unread} unread</span>
            </div>
            <button
              type="button"
              className="text-btn"
              disabled={feed.unread === 0}
              onClick={() => void markRead("/notifications/read-all", "all")}
            >
              <Check size={14} /> Mark all as read
            </button>
          </div>
          {failed && (
            <p className="notification-empty" role="alert">
              Could not load notifications.{" "}
              <button type="button" className="text-btn" onClick={() => void load()}>
                Try again
              </button>
            </p>
          )}
          {loaded && !feed.notifications.length && !failed && (
            <p className="notification-empty">You have no notifications.</p>
          )}
          {!loaded && !failed && (
            <p className="notification-empty" role="status">
              Loading notifications…
            </p>
          )}
          <ul className="notification-list">
            {feed.notifications.slice(0, 20).map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`notification-item ${item.read_at ? "" : "unread"}`}
                  onClick={() => openItem(item)}
                >
                  <strong>{item.title}</strong>
                  <span>{item.body}</span>
                  <small>{relativeTime(item.created_at)}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
