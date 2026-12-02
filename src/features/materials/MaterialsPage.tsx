import { useState } from "react";
import { ExternalLink, Library } from "lucide-react";
import { academicDate } from "../learning/academic";
import type { LearningCourse, StudentActivity } from "../learning/types";
import { CourseFiles } from "./CourseFiles";

export function MaterialsPage({
  courses,
  activities,
  openCourse,
  onSessionExpired,
}: {
  courses: LearningCourse[];
  activities: StudentActivity[];
  openCourse: (id: string, tab?: string) => void;
  onSessionExpired: () => void;
}) {
  const [courseId, setCourseId] = useState("");
  const materials = activities.filter(
    (activity) =>
      activity.status === "Active" &&
      activity.material_url &&
      (!courseId || activity.course_id === courseId),
  );
  const names = new Map(courses.map((course) => [course.id, course]));
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">RESOURCES</span>
          <h1>Learning Materials</h1>
          <p>Reading materials and resources shared by your instructors.</p>
        </div>
      </div>
      <div className="toolbar">
        <select
          aria-label="Filter materials by course"
          value={courseId}
          onChange={(event) => setCourseId(event.target.value)}
        >
          <option value="">All courses</option>
          {courses.map((course) => (
            <option value={course.id} key={course.id}>
              {course.course_code} · {course.course_name}
            </option>
          ))}
        </select>
      </div>
      <section className="card learning-panel">
        <CourseFiles
          courseId={courseId || undefined}
          courseCode={(id) => names.get(id)?.course_code}
          onSessionExpired={onSessionExpired}
          empty={
            !materials.length
              ? courses.length
                ? "Your instructors haven't shared any learning materials yet."
                : "Enroll in a course to see its learning materials."
              : undefined
          }
        />
        {materials.map((activity) => {
          const course = names.get(activity.course_id);
          return (
            <div className="learning-row" key={activity.id}>
              <div className="activity-type-icon">
                <Library size={20} />
              </div>
              <div>
                <strong>{activity.title}</strong>
                <p>
                  {course?.course_code} · Added {academicDate(activity.created_at)}
                </p>
              </div>
              <div className="learning-actions">
                <button
                  className="btn tertiary small"
                  onClick={() => openCourse(activity.course_id, "materials")}
                >
                  View course
                </button>
                <a
                  className="btn secondary small"
                  href={activity.material_url!}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open material <ExternalLink size={15} />
                </a>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
