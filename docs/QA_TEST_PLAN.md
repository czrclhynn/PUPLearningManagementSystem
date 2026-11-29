# PUP LMS – Hands-on QA Test Plan

App: **http://localhost:8443** (API runs on port 3001 behind it).

Mark each step ✅ / ❌. When something fails, note the step number, what you did, and what you saw
(a screenshot or the red toast message helps most).

---

## 0. Setup (5 minutes)

You need **three accounts open at the same time**. Sessions are cookie-based, so use separate browser
windows that don't share cookies:

| Window | Role | How |
|---|---|---|
| A – normal Chrome | **Administrator** | Your admin account from `.env` (`LMS_ADMIN_EMAIL`) |
| B – Chrome Incognito | **Instructor** | Created in step 1.3 |
| C – Edge (or Firefox) | **Student** | Created in step 1.3 |

Tips
- Passwords must be **12–128 characters**.
- Give the student account **an email you can actually read**. The forgot-password test (8.3) sends a real email through Gmail.
- After any save, look for the **toast** (small message, bottom/top corner). Green = success, red = error.
- Press **F5** after saves now and then. Data must still be there after a reload; nothing in the app is sample data anymore.

---

## 1. Administrator (Window A)

### 1.1 Sign in
| # | Action | Expected |
|---|---|---|
| 1 | Open the app, enter admin email + password, **Sign in** | Lands on **Administrator Dashboard** ("ADMINISTRATOR WORKSPACE") |
| 2 | Sign out, then sign in with a wrong password 3–4 times | "Invalid…" style error each time; no hint whether the email exists |
| 3 | Keep trying wrong passwords (~10 times) | Eventually: **"Too many sign-in attempts. Try again in a few minutes."** |

> If you trigger step 3, wait a few minutes before continuing, or skip it until the end.

### 1.2 Dashboard overview
| # | Action | Expected |
|---|---|---|
| 1 | Look at the stat cards | Real counts: total users, students, instructors, courses, enrollments |
| 2 | Look at the service status | **"Database connected"** |
| 3 | Sidebar | Dashboard, Analytics, Class Discussions, Announcements. Sidebar scrolls if the window is short |

### 1.3 Academic terms
| # | Action | Expected |
|---|---|---|
| 1 | Find **Terms** → **Add term**, e.g. "1st Sem AY 2026-2027", 2026-08-01 → 2026-12-31, **Save term** | Toast **"Term added."**, row appears |
| 2 | Add a term whose end date is before its start date | Error **"The end date must be on or after the start date."** |
| 3 | Make your term current | Toast **"… is now the current term."**, "Current" badge |

### 1.4 Accounts
| # | Action | Expected |
|---|---|---|
| 1 | **User management → Add account**: role **Instructor**, name, email, 12+ char password | Toast **"Account created."** |
| 2 | Same again, role **Student** (use your real email) | **"Account created."** |
| 3 | Try a password shorter than 12 characters | Rejected, account not created |
| 4 | Try the same email twice | Rejected (duplicate) |
| 5 | Type in **Search accounts**; use **Filter by role** | List filters as you type/select |
| 6 | **Edit account** → change the name → save | **"Account updated."** |

### 1.5 Courses and enrollment
| # | Action | Expected |
|---|---|---|
| 1 | **Course management → Add course**: code (e.g. `COMP 101`), title, description, instructor = your new instructor, term = your term | **"Course created."** Course shows a **coloured block with the course code** (no broken image) |
| 2 | **Enroll student** → pick the student and the course | **"Student enrolled."** |
| 3 | Deactivate the enrollment | **"Enrollment deactivated."** It disappears unless **Show inactive records** is on |
| 4 | Toggle **Show inactive records**, then reactivate it | **"Enrollment reactivated."** **Leave it active** for the rest of the test |
| 5 | Filter the course list by term | Only courses in that term show |

### 1.6 Bulk import (CSV)
| # | Action | Expected |
|---|---|---|
| 1 | **Bulk import → Students**, paste:<br>`name,email,password`<br>`Test Import,import1@example.com,ImportPass1234` <br>and **preview** first | **"Preview ready: 1 would be created."** Nothing saved yet |
| 2 | Import it for real | **"Imported 1 students…"** |
| 3 | Import the same row again | Row appears under **Skipped rows** with a reason (already exists) |
| 4 | **Enrollments** import: `email,course_code` / `import1@example.com,COMP 101` | Imported; student now on the course roster |
| 5 | Upload a file > 1 MB | **"That file is larger than 1 MB."** |

### 1.7 Instructor registration approval
| # | Action | Expected |
|---|---|---|
| 1 | In a 4th window (or after signing out), on the login page choose **Request instructor access**, fill it in, **Send registration request** | "An administrator will review your request before you can sign in." |
| 2 | Try to sign in as that person | Cannot sign in yet |
| 3 | As admin, see **Pending instructor registrations** → **Approve** | **"Instructor registration approved."** That person can now sign in |
| 4 | Do another one and **Reject** | Confirm prompt, then **"Instructor registration rejected."** |

---

## 2. Instructor: course setup (Window B)

Sign in as the instructor → lands on **Instructor Dashboard**. Sidebar: Dashboard, My Courses,
Gradebook, Attendance, Analytics, Announcements, Calendar, Class Discussions, Study Planner, My Notes.

### 2.1 Grade categories (do this first)
| # | Action | Expected |
|---|---|---|
| 1 | **Gradebook** → pick COMP 101 → **Grade categories** | Default **Activities 40 / Quizzes 30 / Exams 30**, or empty if none set yet; add those three if so |
| 2 | Change weights so they don't total 100 | "Total: …% (weights must total exactly 100%)" shown in red; **Save categories** is disabled |
| 3 | Set them back to 40/30/30 → save | **"Categories saved."** |

### 2.2 Create an assignment
Open the course from **My Courses**.

| # | Action | Expected |
|---|---|---|
| 1 | **Create activity**: type **Assignment**, title "Essay 1", instructions, due date **tomorrow**, max points 100, category Activities, submission type **Text and file**, material link `https://en.wikipedia.org/wiki/Polytechnic_University_of_the_Philippines` → **Save activity** | **"Activity created."** |
| 2 | Try a due date in the past, or more than 60 days away | Rejected ("Manila time. Must be in the future, within 60 days.") |
| 3 | Try a material link starting with `http://` (not https) | **"Enter an HTTPS link for learning materials."** |
| 4 | Create a 2nd assignment "Short Deadline" due **~5 minutes from now**, type **Text response** | Created. Used later to test the deadline lock |

### 2.3 Create a quiz
| # | Action | Expected |
|---|---|---|
| 1 | **Create activity** type **Quiz**, "Quiz 1", due tomorrow, max points 10, category Quizzes, time limit **10** min, attempts allowed **2** | **"Activity created."** |
| 2 | **Quiz questions → Add question**: Multiple choice, 4 choices, mark the correct one, 2 pts | **"Question added."** |
| 3 | Add a **True/False** question, 2 pts | Added |
| 4 | Add a **Short answer** with accepted answer "Manila", 3 pts | Added |
| 5 | Add a **Short answer** with **no** accepted answers, 3 pts (manual grading) | Added |
| 6 | Try saving a multiple choice with only one choice | **"Provide at least two choices and fill in every choice."** |
| 7 | Try 0 points | **"Points must be greater than zero."** |
| 8 | Reorder questions | **"Question order saved."** |

### 2.4 Announcement
| # | Action | Expected |
|---|---|---|
| 1 | **Announcements → New announcement**, course = COMP 101, title + message, post | **"Announcement posted."** |
| 2 | Post with an empty title | **"Enter a title and a message."** |
| 3 | Pin it | **"Announcement pinned."**, moves to the top |

---

## 3. Student (Window C)

Sign in as the student → **Dashboard**.

### 3.1 Dashboard and notifications
| # | Action | Expected |
|---|---|---|
| 1 | Dashboard | COMP 101 under **My courses**; Essay 1 / Short Deadline / Quiz 1 under **Upcoming activities**; academic year matches the current term |
| 2 | Click the **bell** in the header | Notifications for the new activities and the announcement, plus an unread count |
| 3 | Click a notification | Opens the related page; count goes down |

### 3.2 Courses and materials
| # | Action | Expected |
|---|---|---|
| 1 | **My Courses** → search "COMP"; toggle grid/list view | Course found; both views work |
| 2 | Open the course | Course overview, activities and **Learning materials** with your Wikipedia link |
| 3 | **Learning Materials** page, filter by course | Link listed; opens in a new tab |

### 3.3 Global search
| # | Action | Expected |
|---|---|---|
| 1 | Type "Essay" in the header search | Results grouped (Courses / Activities / Materials / Announcements); arrow keys move through them |
| 2 | Pick the result | Opens the activity |

### 3.4 Submit an assignment
| # | Action | Expected |
|---|---|---|
| 1 | **Activities & Assessments → Essay 1** → click submit with nothing filled in | **"Enter your response before submitting."** or **"Attach a file before submitting."** |
| 2 | Attach a file larger than 20 MB, or an .exe | Rejected (only PDF/DOCX/ZIP/images up to 20 MB) |
| 3 | Type a response + attach a small PDF → **Submit response** → confirm | Confirm says "Each activity accepts one submission." Then **"Response submitted."**; status **Submitted**, upload progress bar during upload |
| 4 | Try submitting again | Not possible; one submission per activity |
| 5 | Reload (F5) | Still Submitted, file still listed |
| 6 | Wait until **Short Deadline** passes, then open it | **"The deadline has passed."** / Overdue; cannot submit (late work is blocked by design) |

### 3.5 Take the quiz
| # | Action | Expected |
|---|---|---|
| 1 | Open **Quiz 1** → **Start quiz** | Questions shown with a countdown timer (10 min) |
| 2 | Answer some, close the tab, reopen | **Resume quiz**; saved answers still there |
| 3 | **Submit quiz** → confirm | **"Quiz submitted."**; note "Some answers are awaiting your instructor's review." (manual short answer) |
| 4 | Start attempt #2, then let the timer run out (or set a 1-min quiz to test quickly) | Auto-submits: **"Time is up. Your quiz was submitted."** |
| 5 | Try a 3rd attempt | **"You have used all attempts."** The highest attempt counts |

### 3.6 Personal tools
| # | Action | Expected |
|---|---|---|
| 1 | **Academic Calendar**: opens on the current month; deadlines shown; **Today**, prev/next, Month/Week/Agenda work | Click a deadline → opens the activity |
| 2 | **New study event** with title + start → save | **"Event added."**; edit → **"Event updated."**; delete → **"Event deleted."** |
| 3 | Event ending before it starts | **"The event cannot end before it starts."** |
| 4 | **Study Planner**: add task with due date | **"Task added."**; tick → **"Task completed."**; untick → **"Task reopened."**; drag to reorder → **"Task order saved."**; **Upcoming deadlines** shows course activities |
| 5 | **My Notes**: New note, title + body, course COMP 101 | **"Note created."**; bookmark → **"Note bookmarked."**; search and course filter work; delete → **"Note deleted."** |
| 6 | **Announcements**: the pinned course announcement is shown and unread | **Mark all as read** → **"All marked as read."**; unread count = 0 |

---

## 4. Instructor: grading (Window B)

### 4.1 Review queue and grading
| # | Action | Expected |
|---|---|---|
| 1 | Instructor Dashboard → **Review queue** | COMP 101 shows submissions awaiting grades |
| 2 | Open Essay 1 → the student's submission | Text response + **Download file** link (downloads the PDF) |
| 3 | Enter score 85 + feedback → **Save grade** | **"Grade saved."** |
| 4 | Enter 150 (over max) | Rejected |

### 4.2 Return for revision
| # | Action | Expected |
|---|---|---|
| 1 | On the submission → **Send back for revision**, add a comment and a **Revision due** date | **"Returned for revision."**, status **Returned** |
| 2 | **Student (C):** open Essay 1 | "Returned for revision" + the **Instructor comment**; **Submit revision** available |
| 3 | Student submits revision | Confirm "You can revise only once." → **Revision submitted**; no further revision possible |
| 4 | **Instructor:** open the submission | **Version history** shows both versions; grade the revision |

### 4.3 Quiz review
| # | Action | Expected |
|---|---|---|
| 1 | Quiz 1 → **Quiz attempts** | The student's attempts; objective questions already auto-graded |
| 2 | Award points for the manual short answer → save | **"Review saved."**; more than the question's points → "Points cannot exceed …" |

### 4.4 Gradebook
| # | Action | Expected |
|---|---|---|
| 1 | **Gradebook** → COMP 101 | Grid: students × activities, **Course %** and **PUP grade** columns |
| 2 | Edit a score inline | **"Score saved."**; Course % and PUP grade recalculate |
| 3 | Enter a score above max | **"Enter a score between 0 and …"** |
| 4 | Open **History** for a cell | Each grade change is listed |
| 5 | **Export CSV** | **"Gradebook exported."**; the CSV opens in Excel with the same numbers |

**PUP scale check.** The course % is rounded to a whole number, then converted:

| Course % | PUP grade |
|---|---|
| 97–100 | 1.00 |
| 94–96 | 1.25 |
| 91–93 | 1.50 |
| 88–90 | 1.75 |
| 85–87 | 2.00 |
| 82–84 | 2.25 |
| 79–81 | 2.50 |
| 76–78 | 2.75 |
| 75 (incl. 74.5) | 3.00 |
| below 75 | 5.00 |

Worked example: Essay 1 = 85/100 (Activities 85%) and Quiz 1 = 9/10 (Quizzes 90%), no exams yet.
Exams are empty, so they're left out and the weights re-normalise: (85×40 + 90×30) / 70 = **87.1% → 87 → 2.00**.
Ungraded activities don't count as zero.

### 4.5 Attendance and analytics
| # | Action | Expected |
|---|---|---|
| 1 | **Attendance** → COMP 101, today's date, mark the student **Late** with a remark → **Save attendance** | **"Attendance saved."**; Attendance summary updates |
| 2 | **Student (C): My Attendance** | Today's session: Late + the remark |
| 3 | **Analytics** → COMP 101 | Per activity: submission rate, average score, graded / missing / late counts matching what you did |

---

## 5. Student: results (Window C)

| # | Action | Expected |
|---|---|---|
| 1 | Bell | New notifications: grade posted, returned for revision |
| 2 | **My Grades** | COMP 101 course % and PUP grade **identical to the instructor's gradebook**; Category breakdown; activity scores and feedback |
| 3 | Dashboard → **Latest grades** | Essay 1 and Quiz 1 scores |

---

## 6. Class Discussions (all three windows)

| # | Who | Action | Expected |
|---|---|---|---|
| 1 | Student | **Start a discussion** in COMP 101 | **"Thread posted."** |
| 2 | Instructor | Open it, reply | **"Reply posted."**; student gets a discussion-reply notification |
| 3 | Student | Reply, then edit their own reply, then delete it | **"Reply updated."**, then confirm, then **"Reply deleted."** |
| 4 | Instructor | **Pin**, then **Lock** the thread | **"Thread pinned."**, **"Thread locked."** |
| 5 | Student | Try to reply | "This thread is locked. Only moderators can reply." |
| 6 | Instructor | Hide a reply; toggle **Show hidden**; restore | **"Reply hidden."** / **"Reply restored."**; the student no longer sees a hidden reply |
| 7 | Admin | Open Class Discussions | Can read: "Administrators have read-only access to discussions." No post/reply buttons |

---

## 7. Admin announcements (Window A → C)

| # | Action | Expected |
|---|---|---|
| 1 | Admin: **New announcement** marked **University-wide** | **"Announcement posted."** |
| 2 | Student and instructor | Both see it, with a notification; "University-wide" label |
| 3 | Admin deactivates it | **"Announcement deactivated."**; it disappears for the others after a reload |

---

## 8. Settings and account security (Window C)

| # | Action | Expected |
|---|---|---|
| 1 | Sidebar (bottom) → **Settings**; change name → save | **"Profile saved."**; header name updates |
| 2 | Switch Appearance to **Dark** and back; reload | Theme sticks after reload |
| 3 | Sign out. On the login page click **Forgot password?**, enter the student's real email → **Send reset link** | Same neutral confirmation for any email. A real email arrives (check spam) with a link to `localhost:8443` |
| 4 | Open the link, enter two different passwords | **"The two passwords do not match."** |
| 5 | Enter a valid new password twice | **"Password updated"**, then sign in with the new password |
| 6 | Use the same link again | Rejected (single-use / expired) |
| 7 | Sign in in two browsers as the student. In one, Settings → change password (needs the current one) | **"Password changed. Other sessions were signed out."** The other browser is signed out on its next action |

---

## 9. Access control (should be blocked)

| # | Action | Expected |
|---|---|---|
| 1 | As student, look at the sidebar | No Gradebook, Analytics, Admin, or the instructor's Attendance page |
| 2 | Create a 2nd student **not** enrolled in COMP 101 and sign in | COMP 101 and its activities, announcements and discussions are not visible: "Your courses will appear when an administrator enrolls you." |
| 3 | Create a 2nd instructor with no courses | Gradebook: "You have no assigned courses yet." Cannot see COMP 101 |
| 4 | Admin deactivates the student's account, then the student tries to sign in | Cannot sign in |
| 5 | Admin tries to create an activity | Not offered (only instructors create activities) |

---

## 10. General checks (as you go)

- Reload (F5) on any page: you stay on it and the data stays.
- Resize the window narrow (or use phone view in DevTools, F12): layout stacks and the sidebar still scrolls.
- No page should show placeholder or sample data (fake names, "Lorem", hard-coded courses).
- **Help & Support** opens from the bottom of the sidebar.

## Known, intentional behaviour (not bugs)

- **Late submissions are blocked**, not penalised.
- **One submission per activity**, and **one revision** only after the instructor returns it.
- Quizzes: the **highest attempt** counts.
- Due dates must be **in the future and within 60 days** when created.
- Only instructors create activities; admins manage accounts, courses and enrollments.
