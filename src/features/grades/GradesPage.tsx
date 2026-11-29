import { Progress } from "../../components/ui/Progress";
import { FeedStatus } from "../learning/FeedStatus";
import { useLearning } from "../learning/useLearning";

type CourseGrade = {
  course_id: string;
  course_code: string;
  course_name: string;
  categories: { name: string; weight_percent: string; percent: string | null }[];
  course_percent: string | null;
  rounded_percent: string | null;
  grade_point: string | null;
  grade_label: string | null;
  items: {
    activity_id: string;
    title: string;
    category: string | null;
    max_points: string;
    score: string | null;
    feedback?: string | null;
    submission_status: string | null;
  }[];
};

const pct = (value: string | null) => (value === null ? "—" : `${value}%`);

export function GradesPage({
  compact = false,
  courseId,
  onSessionExpired,
}: {
  compact?: boolean;
  courseId?: string;
  onSessionExpired: () => void;
}) {
  const { data, error, refresh } = useLearning<CourseGrade[]>("/gradebook/mine", onSessionExpired);
  const courses = (data ?? []).filter((course) => !courseId || course.course_id === courseId);
  return (
    <div className={compact ? "embedded-page" : "page"}>
      {!compact && (
        <div className="page-heading">
          <div>
            <span className="eyebrow">PERFORMANCE</span>
            <h1>My Grades</h1>
            <p>See your weighted course grades, scores and results.</p>
          </div>
        </div>
      )}
      {!data ? (
        <FeedStatus error={error} refresh={refresh} />
      ) : (
        <div className="student-grade-list">
          {!courses.length && (
            <section className="card learning-panel">
              <p>No grades have been posted yet.</p>
            </section>
          )}
          {courses.map((course) => (
            <section className="card gradebook learning-panel" key={course.course_id}>
              <div className="student-grade-head">
                <div>
                  <span className="eyebrow">{course.course_code}</span>
                  <h2>{course.course_name}</h2>
                </div>
                <div>
                  <strong>{pct(course.rounded_percent ?? course.course_percent)}</strong>
                  <p>
                    {course.grade_point
                      ? `PUP grade ${course.grade_point}${course.grade_label ? ` · ${course.grade_label}` : ""}`
                      : "No grade yet"}
                  </p>
                </div>
              </div>
              <h3>Category breakdown</h3>
              {!course.categories.length && <p>No grade categories have been set up.</p>}
              {course.categories.map((category) => (
                <div className="grade-bar" key={category.name}>
                  <span>
                    {category.name} ({category.weight_percent}%)
                  </span>
                  <Progress value={Number(category.percent ?? 0)} />
                  <strong>{pct(category.percent)}</strong>
                </div>
              ))}
              <h3>Activities</h3>
              {!course.items.length && <p>No activities in this course yet.</p>}
              {course.items.map((item) => (
                <div className="learning-row" key={item.activity_id}>
                  <div>
                    <strong>{item.title}</strong>
                    <p>
                      {item.category ?? "Uncategorized"}
                      {item.submission_status && ` · ${item.submission_status}`}
                    </p>
                    {item.feedback && <p className="grade-feedback">{item.feedback}</p>}
                  </div>
                  <strong>
                    {item.score ?? "—"}/{item.max_points}
                  </strong>
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
