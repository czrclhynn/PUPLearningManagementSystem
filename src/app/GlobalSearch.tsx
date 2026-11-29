import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { toast } from "../components/ui/Toast";
import { api, errorMessage, type Role } from "./api";
import type { NavigateFn } from "./NotificationBell";

type Results = {
  courses: { id: string; code: string; title: string }[];
  activities: {
    id: string;
    course_id: string;
    course_code: string;
    title: string;
    due_date: string | null;
  }[];
  materials: {
    activity_id: string;
    course_id: string;
    course_code: string;
    title: string;
    material_url: string | null;
  }[];
  announcements: {
    id: string;
    course_id: string | null;
    course_code: string | null;
    title: string;
  }[];
};

export function GlobalSearch({ role, onNavigate }: { role: Role; onNavigate: NavigateFn }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState("");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const active = trimmed.length >= 2;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      api<Results>(`/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((result) => {
          setResults(result);
          setFailed("");
          setSearching(false);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setFailed(errorMessage(error));
          setSearching(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, active]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  function close(clear = true) {
    setOpen(false);
    if (clear) {
      setQuery("");
      setResults(null);
    }
  }
  const toCourse = (id: string, tab: string) => {
    if (role === "Student") onNavigate("course", tab, id);
    else if (role === "Instructor") onNavigate("instructor", "courses");
    else onNavigate("admin");
    close();
  };
  function openMaterial(url: string | null) {
    if (!url?.startsWith("https://")) {
      toast("This material has no secure link to open.", "error");
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
    close();
  }

  const groups = results && [
    {
      label: "Courses",
      items: results.courses.map((course) => ({
        key: `c${course.id}`,
        title: course.title,
        detail: course.code,
        run: () => toCourse(course.id, "overview"),
      })),
    },
    {
      label: "Activities",
      items: results.activities.map((activity) => ({
        key: `a${activity.id}`,
        title: activity.title,
        detail: activity.course_code,
        run: () => toCourse(activity.course_id, "activities"),
      })),
    },
    {
      label: "Materials",
      items: results.materials.map((material) => ({
        key: `m${material.activity_id}`,
        title: material.title,
        detail: material.course_code,
        run: () => openMaterial(material.material_url),
      })),
    },
    {
      label: "Announcements",
      items: results.announcements.map((item) => ({
        key: `n${item.id}`,
        title: item.title,
        detail: item.course_code ?? "University-wide",
        run: () => {
          onNavigate("announcements");
          close();
        },
      })),
    },
  ];
  const nonEmpty = groups?.filter((group) => group.items.length) ?? [];

  return (
    <div
      className="global-search"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          input.current?.focus();
        }
      }}
    >
      <Search size={18} />
      <input
        ref={input}
        aria-label="Search courses, materials"
        placeholder="Search courses, materials..."
        value={query}
        maxLength={100}
        autoComplete="off"
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            nonEmpty[0]?.items[0]?.run();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            root.current?.querySelector<HTMLButtonElement>(".search-results button")?.focus();
          }
        }}
      />
      {open && active && (
        <div className="popover search-results" role="region" aria-label="Search results">
          {failed ? (
            <p className="search-empty" role="alert">
              {failed}
            </p>
          ) : !results || searching ? (
            <p className="search-empty" role="status">
              Searching…
            </p>
          ) : !nonEmpty.length ? (
            <p className="search-empty">No results for “{trimmed}”.</p>
          ) : (
            nonEmpty.map((group) => (
              <section key={group.label}>
                <h3>{group.label}</h3>
                <ul>
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        onClick={item.run}
                        onKeyDown={(event) => {
                          const buttons = Array.from(
                            root.current?.querySelectorAll<HTMLButtonElement>(
                              ".search-results button",
                            ) ?? [],
                          );
                          const at = buttons.indexOf(event.currentTarget);
                          if (event.key === "ArrowDown") {
                            event.preventDefault();
                            buttons[at + 1]?.focus();
                          } else if (event.key === "ArrowUp") {
                            event.preventDefault();
                            (buttons[at - 1] ?? input.current)?.focus();
                          }
                        }}
                      >
                        {item.title}
                        <small>{item.detail}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      )}
    </div>
  );
}
