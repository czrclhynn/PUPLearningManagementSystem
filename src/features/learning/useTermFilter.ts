import { useEffect, useState } from "react";
import { api } from "../../app/api";
import type { LearningCourse } from "./types";

export type TermOption = { id: string; name: string };

/** Id of the current academic term, or undefined while loading / when none is set. */
export function useCurrentTermId() {
  const [id, setId] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    api<{ id: string } | null>("/terms/current", { signal: controller.signal })
      .then((term) => setId(term?.id))
      .catch(() => {
        if (!controller.signal.aborted) setId(undefined);
      });
    return () => controller.abort();
  }, []);
  return id;
}

/** Distinct terms found on the given courses, sorted by name. */
export function termsOf(courses: LearningCourse[]): TermOption[] {
  const seen = new Map<string, string>();
  for (const course of courses)
    if (course.term_id) seen.set(course.term_id, course.term_name ?? "Unnamed term");
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Defaults to the current term when one of the courses belongs to it, otherwise "all". */
export function useTermFilter<T extends LearningCourse>(
  courses: T[],
  currentTermId: string | undefined,
) {
  const [choice, setChoice] = useState<string | null>(null);
  const terms = termsOf(courses);
  const fallback =
    currentTermId && terms.some((term) => term.id === currentTermId) ? currentTermId : "all";
  const termId =
    choice && (choice === "all" || terms.some((term) => term.id === choice)) ? choice : fallback;
  return {
    terms,
    termId,
    setTermId: setChoice,
    visible: termId === "all" ? courses : courses.filter((course) => course.term_id === termId),
  };
}
