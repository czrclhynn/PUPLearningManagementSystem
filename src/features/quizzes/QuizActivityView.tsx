import { ClipboardCheck } from "lucide-react";
import { academicDate } from "../learning/academic";
import { QuizPanel } from "./QuizPanel";

/** Student activity detail for quiz activities, used instead of the submission form. */
export function QuizActivityView({
  activity,
  courseName,
  refresh,
  onSessionExpired,
}: {
  activity: {
    id: string;
    title: string;
    description: string;
    due_date: string | null;
    max_points: number | string;
  };
  courseName?: string;
  refresh: () => void;
  onSessionExpired: () => void;
}) {
  return (
    <div className="activity-detail-grid">
      <section className="card activity-detail">
        <div className="activity-title-row">
          <div className="activity-type-icon">
            <ClipboardCheck size={23} />
          </div>
          <div>
            <span className="eyebrow">{courseName}</span>
            <h2>{activity.title}</h2>
          </div>
        </div>
        <div className="learning-row">
          <span>Due {academicDate(activity.due_date)}</span>
          <span>{activity.max_points} points</span>
        </div>
        <h3>Instructions</h3>
        <p className="learning-text">{activity.description}</p>
      </section>
      <aside className="card submission-card">
        <QuizPanel
          activityId={activity.id}
          onChanged={refresh}
          onSessionExpired={onSessionExpired}
        />
      </aside>
    </div>
  );
}
