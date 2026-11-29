import { useEffect, useRef, useState } from "react";
import { BookOpen, CalendarDays, ClipboardCheck, Users } from "lucide-react";
import { courseAccent } from "../../components/ui/accent";
import { StatCard } from "../../components/ui/StatCard";
import { CourseWorkspace } from "../learning/CourseWorkspace";
import { FeedStatus } from "../learning/FeedStatus";
import { TermFilter } from "../learning/TermFilter";
import { useCurrentTermId, useTermFilter } from "../learning/useTermFilter";
import type { InstructorCourse } from "../learning/types";
import { useLearning } from "../learning/useLearning";

export function InstructorDashboard({
  name,
  onSessionExpired,
  focusCourses = false,
}: {
  name: string;
  onSessionExpired: () => void;
  focusCourses?: boolean;
}) {
  const { data, error, refresh } = useLearning<{ courses: InstructorCourse[] }>(
    "/learning/",
    onSessionExpired,
  );
  const [courseId, setCourseId] = useState("");
  const allCourses = data?.courses ?? [];
  const currentTermId = useCurrentTermId();
  const { terms, termId, setTermId, visible: courses } = useTermFilter(allCourses, currentTermId);
  const selected = courses.find((course) => course.id === courseId) ?? courses[0];
  const loaded = !!data;
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [manageRequest, setManageRequest] = useState(0);
  const manage = (id: string) => {
    setCourseId(id);
    setManageRequest((count) => count + 1);
  };
  useEffect(() => {
    if (!manageRequest) return;
    const target = workspaceRef.current;
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.focus({ preventScroll: true });
  }, [manageRequest]);
  useEffect(() => {
    if (focusCourses && loaded)
      document.getElementById("instructor-courses")?.scrollIntoView({ block: "start" });
  }, [focusCourses, loaded]);

  return (
    <div className="page">
      <section className="role-banner instructor-banner">
        <div>
          <span className="eyebrow light">INSTRUCTOR WORKSPACE</span>
          <h1>Welcome, {name}.</h1>
          <p>Manage your assigned courses, activities, and student work.</p>
        </div>
        <button className="btn light" onClick={refresh}>
          Refresh workspace
        </button>
      </section>
      {data ? (
        <>
          <div className="stats-grid">
            <StatCard
              icon={BookOpen}
              label="Assigned courses"
              value={String(courses.length)}
              foot="Courses on record"
              tone="maroon"
            />
            <StatCard
              icon={Users}
              label="Active enrollments"
              value={String(courses.reduce((total, course) => total + course.enrolled, 0))}
              foot="Across assigned courses"
              tone="blue"
            />
            <StatCard
              icon={CalendarDays}
              label="Active activities"
              value={String(courses.reduce((total, course) => total + course.activity_count, 0))}
              foot="Across assigned courses"
              tone="amber"
            />
            <StatCard
              icon={ClipboardCheck}
              label="Awaiting grading"
              value={String(courses.reduce((total, course) => total + course.review_count, 0))}
              foot="Submissions to review"
              tone="green"
            />
          </div>
          <div className="instructor-grid">
            <section className="card" id="instructor-courses" tabIndex={-1}>
              <div className="section-head">
                <div>
                  <h2>Assigned courses</h2>
                  <p>Open a course to manage its roster and activities.</p>
                </div>
                <TermFilter terms={terms} value={termId} onChange={setTermId} />
              </div>
              {courses.map((course) => (
                <div className="managed-course" key={course.id}>
                  <div className={`course-badge ${courseAccent(course.course_code)}`}>
                    <BookOpen size={18} />
                  </div>
                  <div>
                    <strong>{course.course_name}</strong>
                    <p>
                      {course.course_code}
                      {course.term_name ? ` · ${course.term_name}` : ""} · {course.enrolled} active
                      enrollments · {course.status}
                    </p>
                  </div>
                  <button
                    className="btn tertiary small"
                    aria-pressed={selected?.id === course.id}
                    onClick={() => manage(course.id)}
                  >
                    Manage course
                  </button>
                </div>
              ))}
              {!courses.length && <p>Assigned courses will appear here.</p>}
            </section>
            <section className="card review-queue">
              <div className="section-head">
                <div>
                  <h2>Review queue</h2>
                  <p>Submissions awaiting grades by course</p>
                </div>
              </div>
              {courses
                .filter((course) => course.review_count > 0)
                .map((course) => (
                  <div className="learning-row" key={course.id}>
                    <div>
                      <strong>{course.course_code}</strong>
                      <p>{course.review_count} awaiting grading</p>
                    </div>
                    <button className="btn tertiary small" onClick={() => manage(course.id)}>
                      Review course
                    </button>
                  </div>
                ))}
              {!courses.some((course) => course.review_count > 0) && (
                <p>No submissions are awaiting review.</p>
              )}
            </section>
          </div>
          {selected && (
            <div
              ref={workspaceRef}
              id="course-workspace"
              tabIndex={-1}
              className="course-workspace-anchor"
            >
              <p className="managing-banner" role="status">
                Managing: <strong>{selected.course_code}</strong> · {selected.course_name}
              </p>
              <CourseWorkspace
                key={selected.id}
                courseId={selected.id}
                canManage
                onChange={refresh}
                onSessionExpired={onSessionExpired}
              />
            </div>
          )}
        </>
      ) : (
        <FeedStatus error={error} refresh={refresh} />
      )}
    </div>
  );
}
