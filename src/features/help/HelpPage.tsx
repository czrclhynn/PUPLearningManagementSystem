import { useState } from "react";
import { LifeBuoy, Search } from "lucide-react";
import type { SessionUser } from "../../app/api";

type Faq = { q: string; a: string };
type Section = { title: string; items: Faq[] };

const student: Section[] = [
  {
    title: "Submitting work",
    items: [
      {
        q: "How do I submit an activity?",
        a: "Open My Courses, choose a course, then the Activities tab. Pick the activity, add your text answer or attach a file, and submit. You can revise a submission until the deadline unless your instructor has locked it.",
      },
      {
        q: "Which files can I upload?",
        a: "PDF, DOCX, ZIP and image files up to 20 MB each. Files are stored privately and are visible only to you and your instructor.",
      },
      {
        q: "Late work is not accepted after the deadline. What does that mean?",
        a: "Once an activity's deadline passes, the submit option is closed. Contact your instructor before the deadline if you need an extension.",
      },
      {
        q: "What does Returned for revision mean?",
        a: "Your instructor sent the work back with feedback. Open the activity, read the comments, and resubmit before the deadline. Earlier versions are kept in your history.",
      },
    ],
  },
  {
    title: "Quizzes",
    items: [
      {
        q: "How do quiz time limits work?",
        a: "The timer starts when you open the quiz and keeps running even if you close the page. Answers are submitted automatically when time runs out, so make sure your connection is stable before you begin.",
      },
    ],
  },
  {
    title: "Grades",
    items: [
      {
        q: "How are grades shown?",
        a: "Grades use the PUP scale from 1.00 (highest) to 5.00 (failing). An activity that has not been graded yet shows No grade yet, which is not a failing mark.",
      },
    ],
  },
  {
    title: "Account",
    items: [
      {
        q: "How do I reset my password?",
        a: "On the sign-in page choose Forgot password and follow the link sent to your registered email. You can also change your password under Settings while signed in.",
      },
    ],
  },
];

const instructor: Section[] = [
  {
    title: "Course work",
    items: [
      {
        q: "How do I create an activity or quiz?",
        a: "Open Instructor Workspace, manage a course, and choose New activity. Set the type, deadline, points and submission rules. Quizzes also take questions and a time limit.",
      },
      {
        q: "How do I return work for revision?",
        a: "Open the submission from the course workspace or gradebook and choose Return for revision with a comment. The student is notified and can resubmit before the deadline.",
      },
    ],
  },
  {
    title: "Grading",
    items: [
      {
        q: "How do gradebook categories work?",
        a: "Each course has weighted categories that must total 100%. The default is 40/30/30. Adjust the weights in the Gradebook before grading begins to avoid recalculating.",
      },
      {
        q: "Can I export grades?",
        a: "Yes. The Gradebook has a CSV export for the selected course.",
      },
    ],
  },
  {
    title: "Class management",
    items: [
      {
        q: "How do I take attendance?",
        a: "Open Attendance, choose a course and date, mark each student, then save. Saved records appear on the student's attendance page.",
      },
      {
        q: "Where can I see how my class is doing?",
        a: "Analytics shows submission rates, grade distribution and at-risk students for your courses.",
      },
    ],
  },
];

const admin: Section[] = [
  {
    title: "Academic setup",
    items: [
      {
        q: "How do I manage terms?",
        a: "Open Admin, then Terms. Create a term with start and end dates and mark one as current. Courses can be assigned to a term from the course editor.",
      },
      {
        q: "Why deactivate instead of delete?",
        a: "Deactivating keeps grades, submissions and history intact. Records can be reactivated later, while deleting would remove related data.",
      },
    ],
  },
  {
    title: "Bulk data",
    items: [
      {
        q: "What CSV formats does import accept?",
        a: "Import supports users, courses and enrollments. Each needs a header row; the Import tab shows the exact columns and lets you run a dry-run preview before creating anything.",
      },
      {
        q: "How do I find records in long lists?",
        a: "Lists are paginated. Use the search box to match names, emails or codes, and the page controls below the table to move through results.",
      },
    ],
  },
];

const sectionsFor = (role: SessionUser["role"]) =>
  role === "Administrator" ? admin : role === "Instructor" ? instructor : student;

export function HelpPage({ role }: { role: SessionUser["role"] }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const sections = sectionsFor(role)
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => `${item.q} ${item.a}`.toLowerCase().includes(query)),
    }))
    .filter((section) => section.items.length);
  return (
    <div className="page help-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">SUPPORT</span>
          <h1>Help &amp; Support</h1>
          <p>Answers for {role.toLowerCase()}s using the PUP Learning Portal.</p>
        </div>
      </div>
      <div className="toolbar card">
        <div className="search-field">
          <Search size={18} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search help"
            placeholder="Search help topics..."
          />
        </div>
      </div>
      <div className="help-layout">
        <div className="help-sections">
          {sections.map((section) => (
            <section className="card help-section" key={section.title}>
              <h2>{section.title}</h2>
              {section.items.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </section>
          ))}
          {!sections.length && (
            <div className="empty-state" role="status">
              <Search size={30} />
              <h3>No matching help topics</h3>
              <p>Try different words, or contact the registrar or your instructor.</p>
            </div>
          )}
        </div>
        <aside className="card help-contact">
          <LifeBuoy size={26} />
          <h2>Contact the registrar or your instructor</h2>
          <p>
            For enrollment, grade or account concerns, visit the registrar&apos;s office during
            office hours, or message your instructor through course announcements and discussions.
          </p>
        </aside>
      </div>
    </div>
  );
}
