import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Role } from "../../app/api";

export type CourseOption = { id: string; code: string; name: string };

/** Courses a staff member may pick from: assigned courses for instructors, all courses for admins. */
export function useCourseOptions(role: Role, onSessionExpired: () => void) {
  const [courses, setCourses] = useState<CourseOption[] | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => {
    setError("");
    setTick((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const path = role === "Administrator" ? "/admin/dashboard" : "/learning/";
    api<{ courses: { id: string; course_code: string; course_name: string }[] }>(path, {
      signal: controller.signal,
    })
      .then((result) =>
        setCourses(
          result.courses.map((course) => ({
            id: course.id,
            code: course.course_code,
            name: course.course_name,
          })),
        ),
      )
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [role, tick, onSessionExpired]);
  return { courses, error, retry };
}
