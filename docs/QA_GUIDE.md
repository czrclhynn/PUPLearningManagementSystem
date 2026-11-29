# PUP LMS – Full QA Guide (UI, API, Database, Email)

This guide checks every action a **Student**, **Instructor** and **Administrator** can take, the API
call behind each one, the row it writes in the database, and the email or notification it sends.
It uses **real records**: you create the accounts, courses and submissions yourself and follow them
from the first click to the database.

How it is laid out:

| Part | What it covers |
|---|---|
| [0. Before you start](#0-before-you-start) | Servers, accounts, browsers, Playwright, database access, naming rules |
| [1. Smoke check](#1-smoke-check-5-minutes) | Is the API, database and SMTP up? |
| [2. The main story flow](#2-the-main-story-flow-real-data-end-to-end) | One continuous run: instructor signs up → admin approves → course → student → submit → grade → email |
| [3. Feature checklists by role](#3-feature-checklists-by-role) | Every remaining button, per role |
| [4. Access control and security](#4-access-control-and-security) | What must be blocked |
| [5. API coverage matrix](#5-api-coverage-matrix) | All 91 endpoints, who may call them, where they are tested |
| [6. User scenarios](#6-user-scenarios-how-it-feels) | Personas, what they feel, what to watch for in the design |
| [7. Reporting and cleanup](#7-reporting-bugs-and-cleaning-up) | Bug template, test data cleanup |

Every step uses the same columns:

- **Do**: what you click or type.
- **Locator**: the Playwright locator that finds that control (copied from the source code).
- **API**: the request the page sends (open DevTools → Network → filter `api/` to watch it).
- **Expect**: what must happen on screen.
- **DB**: the SQL check that proves it was really saved (read-only `SELECT`s, see 0.5).

Mark each step ✅ / ❌ / ⚠️ (works but feels wrong; write down why).

---

## 0. Before you start

### 0.1 Servers

| Thing | Default | Notes |
|---|---|---|
| Web app (Vite) | `http://localhost:8443` | `npm run dev` |
| API (Fastify) | port `3001`, reached through Vite at `/api/...` | `npm run dev:api` |
| Database | Supabase Postgres, schema `lms` | Migrations `001`–`009` must be applied (`npm run db:migrate`) |
| File storage | Supabase Storage, private bucket `submissions` | 20 MB limit; PDF, DOCX, ZIP, images |
| Email | Gmail SMTP via `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` in `.env` | Only the **password reset** email is sent by the app (see 0.6) |

`APP_URL` is not set in `.env`, so reset links point to `http://localhost:8443`. That is right for
local QA. On any deployed server `APP_URL` must be an `https://` URL or the API refuses to start in
production mode.

### 0.2 Browsers: one per role

Sessions use a cookie (`pup_session`), so each role needs its own cookie jar:

| Window | Role | How |
|---|---|---|
| A – Chrome | Administrator | `LMS_ADMIN_EMAIL` / `LMS_ADMIN_PASSWORD` from `.env` (created by `npm run db:bootstrap-admin`) |
| B – Chrome Incognito | Instructor | You create it in step 2.2 |
| C – Edge or Firefox | Student | You create it in step 2.6 |

In Playwright this is one `browser.newContext()` per role.

### 0.3 Test data naming

Use one prefix per QA run so you can find and clean up your data, e.g. today's date `QA1130`:

| Record | Example |
|---|---|
| Instructor | name `QA1130 Instructor`, email `yourgmail+qa1130-inst@gmail.com` |
| Student | name `QA1130 Student`, email `yourgmail+qa1130-stud@gmail.com` |
| Term | `QA1130 1st Sem AY 2026-2027` |
| Course | code `QA1130-COMP101`, name `QA1130 Intro to Computing` |

Gmail **plus-addressing** (`you+anything@gmail.com`) lands in your own inbox, so every account can
receive the reset email while still being a unique email in the database.

Do **not** use `@example.test` for anything you want to receive by email: the app silently drops
mail to that domain on purpose.

Passwords: **12–128 characters** everywhere (create, import, reset, change).

### 0.4 Playwright setup

```bash
npx playwright install chromium
npx playwright codegen http://localhost:8443      # click around, it records locators for you
```

Rules that apply to this codebase:

- Prefer `getByRole(...)` and `getByLabel(..., { exact: true })`. Every locator in this guide was
  taken from an `aria-label`, `<label>` or button text in `src/`.
- Form controls wrapped inside a `<label>` include their **current value** in the accessible name.
  That is why most selects and inputs also have an `aria-label`. Always pass `{ exact: true }`.
- Toasts appear in `.toast-stack` (`aria-live="polite"`). Check them with
  `page.getByText('Term added.')`.
- Login errors are `role="alert"`; login notices are `role="status"`.
- Any **POST/PUT/PATCH/DELETE** sent straight to the API needs the header `X-LMS-Request: 1`, or the
  API answers `403 Request could not be verified.` The app adds it for you; `page.request` calls
  must add it themselves.
- Request bodies are strict: an unknown field gives `400 Check the required fields and try again.`
  Send only the fields the endpoint expects.

Starter for a multi-role run:

```ts
import { test, expect } from "@playwright/test";

test("instructor signup → admin approval → instructor login", async ({ browser }) => {
  const run = `QA${Date.now().toString().slice(-6)}`;
  const instEmail = `yourgmail+${run}-inst@gmail.com`;
  const password = "Correct-Horse-12";

  // Instructor requests access
  const inst = await (await browser.newContext()).newPage();
  await inst.goto("http://localhost:8443/");
  await inst.getByRole("button", { name: "Request instructor access" }).click();
  await inst.getByLabel("Name").fill(`${run} Instructor`);
  await inst.getByLabel("Email").fill(instEmail);
  await inst.getByLabel("Password", { exact: true }).fill(password);
  await inst.getByRole("button", { name: /Send registration request/ }).click();
  await expect(inst.getByRole("status")).toHaveText(
    "If this email is available, your request will appear in administrator review.",
  );

  // Admin approves
  const admin = await (await browser.newContext()).newPage();
  await admin.goto("http://localhost:8443/");
  await admin.getByLabel("Email").fill(process.env.LMS_ADMIN_EMAIL!);
  await admin.getByLabel("Password", { exact: true }).fill(process.env.LMS_ADMIN_PASSWORD!);
  await admin.getByRole("button", { name: /Sign in/ }).click();
  await admin.getByRole("button", { name: "User Management" }).click();
  await admin.getByRole("button", { name: `Approve instructor ${run} Instructor` }).click();
  await expect(admin.getByText("Instructor registration approved.")).toBeVisible();

  // Instructor can now sign in
  await inst.getByRole("button", { name: "Back to sign in" }).click();
  await inst.getByLabel("Email").fill(instEmail);
  await inst.getByLabel("Password", { exact: true }).fill(password);
  await inst.getByRole("button", { name: /Sign in/ }).click();
  await expect(inst.getByRole("heading", { name: `Welcome, ${run} Instructor.` })).toBeVisible();
});
```

The existing live specs in `e2e/*-live.spec.ts` and `e2e/live-helpers.ts` show the same patterns
(`createFixture`, `signIn`, `createActivity`).

`e2e/qa-endpoints-live.spec.ts` calls every endpoint in section 5 with the allowed role and the
refusals in 4.2, and prints a pass/fail line per check. Set `LMS_QA_REPORT=<path>` to also save the
results as JSON.

### 0.5 Database access (proof that it was really saved)

Open **Supabase → SQL Editor** and run read-only `SELECT`s. All tables live in schema `lms`:

`users, sessions, password_resets, terms, courses, enrollments, activities, submissions,
submission_versions, grades, grade_categories, grade_history, grade_scale, quiz_questions,
quiz_attempts, quiz_answers, announcements, announcement_reads, notifications, calendar_events,
notes, planner_tasks, discussion_threads, discussion_replies, attendance, schema_migrations`

Handy queries (replace `QA1130` with your prefix):

```sql
-- migrations applied (expect 001 … 009)
SELECT * FROM lms.schema_migrations ORDER BY 1;

-- your test accounts
SELECT id, name, email, role, status, instructor_approval, last_login_at
FROM lms.users WHERE name LIKE 'QA1130%';

-- active sessions for an account
SELECT count(*) FROM lms.sessions s JOIN lms.users u ON u.id = s.user_id
WHERE u.email = 'yourgmail+qa1130-stud@gmail.com' AND s.expires_at > now();

-- notifications a user received
SELECT kind, title, link, read_at, created_at FROM lms.notifications n
JOIN lms.users u ON u.id = n.user_id
WHERE u.email = 'yourgmail+qa1130-stud@gmail.com' ORDER BY created_at DESC;
```

Never run `UPDATE`/`DELETE` while testing unless the step says so. The point is to prove the app
did the write.

### 0.6 What sends email, and what does not

Read from `apps/api/src/mail.ts` and the modules that call it:

| Event | Email? | In-app notification? |
|---|---|---|
| Forgot password → **Send reset link** | ✅ "Reset your PUP LMS password" (link valid 30 min, single use) | – |
| Instructor registration submitted | ❌ | ❌ (shows up in admin's *Pending instructor registrations*) |
| Admin approves / rejects instructor | ❌ | ❌ |
| Admin creates an account | ❌ | – |
| New activity or quiz posted | ❌ | ✅ to every active enrolled student: "New assignment: …" / "New quiz: …" |
| Submission graded (course workspace or gradebook) | ❌ | ✅ "Your work has been graded" |
| Submission returned for revision | ❌ | ✅ "A submission was returned for revision" |
| Short-answer quiz attempt reviewed | ❌ | ✅ "Quiz reviewed" |
| Announcement posted | ❌ | ✅ "New announcement: …" |
| Reply on your discussion thread | ❌ | ✅ "New reply to your discussion" |

> **QA note (gap to raise with the team):** an approved or rejected instructor is never told. They
> only find out by trying to sign in. A newly created student is not emailed their login either.
> Log this as a product question, not as a failing test.

If SMTP is not configured, the API logs `Mail is not configured (SMTP_* and MAIL_FROM); emails are
skipped.` once and the reset screen still says "If that account exists, a reset link has been
sent." Check the API console in step 1.

---

## 1. Smoke check (5 minutes)

| # | Do | API | Expect |
|---|---|---|---|
| 1.1 | Open `http://localhost:3001/health` (the API port directly; Vite only forwards `/api/...`) | `GET /health` | `{"status":"ok"}` |
| 1.2 | Open `http://localhost:8443/api/health/database` | `GET /api/health/database` | `{"status":"ok","ssl":true}`. `503 Database migration is required.` means migrations are missing |
| 1.3 | Sign in as admin, look at **Overview** | `GET /api/admin/dashboard` | Heading **Platform administration**; stat cards show real counts (database status is checked in 1.2, not on this page) |
| 1.4 | Look at the API terminal | – | No `Mail is not configured` warning. If you see it, SMTP tests in 2.20 will fail |
| 1.5 | **DB**: `SELECT * FROM lms.schema_migrations` | – | Nine rows, `001` … `009` |

---

## 2. The main story flow (real data, end to end)

Do these in order. Each step depends on the one before it. Total time is about 60–90 minutes.

### 2.1 Admin signs in and creates a term (Window A)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Enter admin email and password, click **Sign in** | `getByLabel('Email')`, `getByLabel('Password', {exact:true})`, `getByRole('button', {name:/Sign in/})` | `POST /api/auth/login` → 200 | Lands on **Administrator Dashboard** | `last_login_at` updated for admin; one new row in `lms.sessions` |
| 2 | Tick **Remember me** on a later login | `getByLabel('Remember me')` | same, `remember:true` | Cookie has `Max-Age` (7 days) instead of a session cookie (12 h) | `sessions.expires_at` ≈ now + 7 days |
| 3 | Click tab **Terms** → **Add term** | `getByRole('button', {name:'Terms'})`, then the add button | – | Form opens with **Term name**, **Starts on**, **Ends on** | – |
| 4 | Name `QA1130 1st Sem AY 2026-2027`, 2026-08-01 → 2026-12-31, **Save term** | `getByLabel('Term name')`, `getByLabel('Starts on')`, `getByLabel('Ends on')`, `getByRole('button',{name:'Save term'})` | `POST /api/admin/terms` → 201 | Toast **Term added.**; row appears | `SELECT * FROM lms.terms WHERE name LIKE 'QA1130%'` → 1 row |
| 5 | Add a term ending before it starts | same | none sent (client check) | **The end date must be on or after the start date.** If the request is sent straight to the API it answers `422` **The term must end after it starts.** | no row |
| 6 | **Edit** your term, change the name, save | `getByRole('button',{name:'Edit term QA1130 …'})` | `PUT /api/admin/terms/:id` → 200 | **Term updated.** | name changed |
| 7 | **Set as current** | `getByRole('button',{name:'Set QA1130 … as current'})` | `POST /api/admin/terms/:id/current` | **QA1130 … is now the current term.**; "Current" badge | `is_current = true` on this term only |

### 2.2 Someone requests instructor access (Window B, signed out)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | On the login page click **Request instructor access** | `getByRole('button',{name:'Request instructor access'})` | – | Heading **Request instructor access**; Name field appears | – |
| 2 | Name `QA1130 Instructor`, email `you+qa1130-inst@gmail.com`, password (12+ chars), **Send registration request** | `getByLabel('Name')`, `getByLabel('Email')`, `getByLabel('Password',{exact:true})`, `getByRole('button',{name:/Send registration request/})` | `POST /api/auth/instructor-registration` → **202** | `role="status"`: **If this email is available, your request will appear in administrator review.** Form returns to sign-in | `role='Instructor', status='Inactive', instructor_approval='Pending'` |
| 3 | Try to sign in right away | sign-in fields | `POST /api/auth/login` → 401 | **That email or password is incorrect, or the account is inactive.** | `last_login_at` still null |
| 4 | Submit the same email again | – | 202 | Same generic message (by design: it never reveals whether the email exists) | Still exactly one row; name/password **not** overwritten |
| 5 | Password with 11 characters | – | blocked by the browser (`minLength=12`) | Browser validation bubble | no row |
| 6 | Send 9 requests within 5 minutes from one machine | – | 9th → **429** | **Too many registration attempts. Try again in a few minutes.** | – |

> ⚠️ Design check for step 3: the pending instructor sees "incorrect, or the account is inactive". Note
> how that feels in scenario 6.2.

### 2.3 Admin reviews the request (Window A)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Tab **User Management** | `getByRole('button',{name:'User Management'})` | `GET /api/admin/accounts` | Section **Pending instructor registrations** lists `QA1130 Instructor` with email | – |
| 2 | Click **Approve** | `getByRole('button',{name:'Approve instructor QA1130 Instructor'})` | `PATCH /api/admin/accounts/:id/instructor-approval` `{decision:"Approved"}` → 204 | Toast **Instructor registration approved.**; row leaves the pending list; account appears in the list as Instructor, Active | `status='Active', instructor_approval='Approved'` |
| 3 | (Second test account) Register `QA1130 Rejected`, then **Reject** → confirm | `getByRole('button',{name:'Reject instructor QA1130 Rejected'})` | same, `Rejected` → 204 | Browser confirm **Reject this instructor registration?**; toast **Instructor registration rejected.** | `status='Inactive', instructor_approval='Rejected'` |
| 4 | Rejected person tries to sign in | – | 401 | Generic incorrect/inactive message | – |
| 5 | Approve the same request in a second tab after it was already handled | – | 409 | **This instructor request is no longer pending.** | unchanged |

### 2.4 Instructor signs in for the first time (Window B)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Sign in with the approved account | sign-in fields | `POST /api/auth/login` → 200; then `GET /api/learning` | **Instructor Dashboard**, heading **Welcome, QA1130 Instructor.**; **Assigned courses** is empty | `last_login_at` set |
| 2 | Check the sidebar | `getByRole('button',{name:'Gradebook'})` etc. | – | Dashboard, My Courses, Gradebook, Attendance, Analytics, Announcements, Calendar, Class Discussions, Study Planner, My Notes | – |

### 2.5 Admin creates the course (Window A)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Tab **Course Management** → **Add course** | `getByRole('button',{name:'Course Management'})`, `getByRole('button',{name:/Add course/})` | – | Dialog **Add course** | – |
| 2 | Course code `QA1130-COMP101`, name, description, Instructor = `QA1130 Instructor`, Term = your term, Status Active, **Save** | `getByLabel('Course code')`, `getByLabel('Course name')`, `getByLabel('Description')`, `getByLabel('Instructor',{exact:true})`, `getByLabel('Term',{exact:true})`, `getByRole('button',{name:'Save'})` | `POST /api/admin/courses` → 201 | **Course created.**; coloured block with the course code, no broken image | `SELECT c.*, u.name FROM lms.courses c JOIN lms.users u ON u.id=c.instructor_id WHERE course_code='QA1130-COMP101'` |
| 3 | Same course code again | – | 409 | **That course code is already in use.** | still 1 row |
| 4 | **Filter by term** → your term | `getByLabel('Filter by term')` | `GET /api/admin/courses?termId=…` | Only courses of that term | – |
| 5 | **Edit course QA1130-COMP101**, change the name, save | `getByRole('button',{name:'Edit course QA1130-COMP101'})` | `PUT /api/admin/courses/:id` | **Course updated.** | name changed |
| 6 | Window B: reload the instructor dashboard | – | `GET /api/learning` | Course appears under **Assigned courses** with **Manage course** | – |

### 2.6 Admin creates the student (Window A)

Students cannot sign themselves up. An admin creates them here or by CSV (3.1.4).

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | **User Management** → **Add account** | `getByRole('button',{name:/Add account/})` | – | Dialog **Add account**; Role offers Student / Instructor only (no admin creation from the UI) | – |
| 2 | Name `QA1130 Student`, email `you+qa1130-stud@gmail.com`, Role Student, Password 12+ chars, **Save** | `getByLabel('Name')`, `getByLabel('Email')`, `getByLabel('Role',{exact:true})`, `getByLabel('Password')`, `getByRole('button',{name:'Save'})` | `POST /api/admin/accounts` → 201 | **Account created.** | `role='Student', status='Active'` |
| 3 | Same email again | – | 409 | **That email is already registered.** | 1 row |
| 4 | Password of 11 characters | – | 400 | Rejected, nothing created | – |
| 5 | **Search accounts** `QA1130`; **Filter by role** Student | `getByLabel('Search accounts')`, `getByLabel('Filter by role')` | `GET /api/admin/accounts?q=…&role=Student` | List narrows while you type | – |

### 2.7 Admin enrolls the student (Window A)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Tab **Enrollments** → **Enroll student**, choose student and course, **Enroll** | `getByRole('button',{name:'Enrollments'})`, `getByRole('button',{name:/Enroll student/})`, `getByLabel('Student',{exact:true})`, `getByLabel('Course',{exact:true})`, `getByRole('button',{name:'Enroll'})` | `POST /api/admin/enrollments` → 201 | **Student enrolled.** | `SELECT * FROM lms.enrollments e JOIN lms.users u ON u.id=e.student_id WHERE u.name='QA1130 Student'` → `status='Active'` |
| 2 | **Manage enrollment for QA1130 Student in QA1130-COMP101** → **Deactivate** | `getByRole('button',{name:'Manage enrollment for QA1130 Student in QA1130-COMP101'})` | `PATCH /api/admin/enrollments/:id` `{status:"Inactive"}` | **Enrollment deactivated.** Row hidden unless **Show inactive records** is ticked | `status='Inactive'` |
| 3 | Tick **Show inactive records** → reactivate | `getByLabel('Show inactive records')` | same, `Active` | **Enrollment reactivated.** Keep it **active** | `status='Active'` |
| 4 | Window B: reload | – | – | Student appears in the course **Class roster** | – |

### 2.8 Student's first sign-in (Window C)

| # | Do | Locator | API | Expect |
|---|---|---|---|---|
| 1 | Sign in as the student | sign-in fields | `POST /api/auth/login`, `GET /api/learning`, `GET /api/notifications` | **Dashboard**, **Welcome, QA1130!** (first name only) |
| 2 | **My Courses** | `getByRole('button',{name:'My Courses'})` | – | The course card with **View course**; grid/list toggles (`getByLabel('Grid view')`, `getByLabel('List view')`) |
| 3 | **Search courses** `COMP101`, then `zzz` | `getByLabel('Search courses')` | – | Filters; `zzz` shows **No courses found** / **Try another course title or code.** |
| 4 | Notification bell | `getByRole('button',{name:/^Notifications/})` | `GET /api/notifications` | Nothing yet (no activities posted) |

### 2.9 Instructor sets up grading categories (Window B)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Sidebar **Gradebook** → pick the course | `getByLabel('Course',{exact:true})` | `GET /api/gradebook/courses/:id` | Default categories Activities 40 / Quizzes 30 / Exams 30 | `lms.grade_categories` for the course |
| 2 | **Manage categories**, set weights that sum to 90, **Save categories** | `getByRole('button',{name:'Manage categories'})`, `getByLabel('Weight (%)')` | `PUT /api/gradebook/courses/:id/categories` → 422 | **Category weights must add up to 100%.** | unchanged |
| 3 | Two categories with the same name | `getByLabel('Category name')` | 422 | **Category names must be different from each other.** | unchanged |
| 4 | Restore 40/30/30, save | – | 200 | **Categories saved.** | weights saved |

### 2.10 Instructor posts an assignment (Window B)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Dashboard → **Manage course** | `getByRole('button',{name:'Manage course'})` | `GET /api/learning/courses/:id` | Course workspace scrolls into view: **Class roster**, **Course activities** | – |
| 2 | **Create activity**: title `QA1130 Essay 1`, instructions, due date tomorrow (Manila time), Maximum points 100, Activity type Assignment, Category Activities, Submission type **Text and file**, material link `https://example.com/reading.pdf`, **Save activity** | `getByRole('button',{name:/Create activity/})`, `getByLabel('Activity title')`, `getByLabel('Instructions')`, `getByLabel('Due date (Manila time)')`, `getByLabel('Maximum points')`, `getByLabel('Activity type',{exact:true})`, `getByLabel('Category',{exact:true})`, `getByLabel('Submission type',{exact:true})`, `getByLabel('Learning material link (optional)')`, `getByRole('button',{name:'Save activity'})` | `POST /api/learning/courses/:id/activities` → 201 | **Activity created.** | `lms.activities` row; `lms.notifications` row `kind='activity'` for the student |
| 3 | Material link `http://…` (not https) | – | 422 | **Enter an HTTPS link for learning materials.** | – |
| 4 | Assignment with a time limit / attempts | `getByLabel('Time limit (minutes)')` | 422 | **Time limits and multiple attempts apply to quizzes only.** | – |
| 5 | **Edit activity**, change instructions, save | `getByRole('button',{name:'Edit activity'})` | `PUT …/activities/:activityId` | **Activity updated.** | updated |
| 6 | Window C: bell | `getByRole('button',{name:/Notifications, \d+ unread/})` | `GET /api/notifications` | **New assignment: QA1130 Essay 1**; clicking it opens Activities | `read_at` set after click (`POST /api/notifications/:id/read`) |

### 2.11 Instructor builds a quiz (Window B)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | **Create activity**, type **Quiz**, category Quizzes, max points 10, time limit 10, attempts 2, due tomorrow | as above + `getByLabel('Attempts allowed')` | `POST …/activities` | **Activity created.** Student notified "New quiz: …" | `kind='quiz'` |
| 2 | Select the quiz → **Manage questions** | `getByLabel('Select activity')`, `getByRole('button',{name:'Manage questions'})` | `GET /api/quizzes/:activityId/questions` | Panel **Quiz questions · …** | – |
| 3 | Multiple choice: prompt, 3 choices, mark correct, 2 points, **Add question** | `getByLabel('Question type',{exact:true})`, `getByLabel('Question',{exact:true})`, `getByLabel('Choice 1')`, `getByLabel('Correct answer: Choice 2')`, `getByRole('button',{name:'Add choice'})`, `getByLabel('Points',{exact:true})`, `getByRole('button',{name:'Add question'})` | `POST /api/quizzes/:activityId/questions` → 201 | **Question added.** | `lms.quiz_questions` |
| 4 | True/False question | `getByLabel('True')` / `getByLabel('False')` | same | **Question added.** | – |
| 5 | Short answer **with no accepted answers** (forces manual grading) | `getByLabel('Accepted answers')` left empty | same | **Question added.** | – |
| 6 | Only one choice filled | – | client check | **Provide at least two choices and fill in every choice.** | – |
| 7 | **Move down** the first question | `getByRole('button',{name:'Move down: <prompt>'})` | `PUT /api/quizzes/:activityId/questions/order` | **Question order saved.** | `position` swapped |
| 8 | **Edit: <prompt>** → change text → **Save question** | `getByRole('button',{name:'Edit: <prompt>'})` | `PATCH …/questions/:questionId` | **Question saved.** | – |
| 9 | **Deactivate: <prompt>** then reactivate | `getByRole('button',{name:'Deactivate: <prompt>'})` | `PATCH` `{status}` | **Question deactivated.** / **Question reactivated.** | `status` |

### 2.12 Student submits the assignment (Window C)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | **Activities & Assessments** → filter **Pending** → **Open activity** | `getByRole('button',{name:'Pending'})`, `getByRole('button',{name:'Open activity'})` | – | Instructions and the material link | – |
| 2 | Click submit with empty response | – | client check | **Enter your response before submitting.** | – |
| 3 | Attach a 25 MB file | `getByLabel('Attach file')` | client or `upload-url` 400/422 | Rejected; hint **PDF, DOCX, ZIP or image, up to 20 MB.** | – |
| 4 | Rename a `.txt` to `.pdf` and attach | – | upload succeeds, `submit` → 400 | **The uploaded file could not be verified.** (file content is checked against its type) | no submission |
| 5 | Type a response, attach a real PDF, submit, accept the confirm **Submit this response? Each activity accepts one submission.** | `getByLabel('Response')`, `getByLabel('Attach file')` | `POST …/activities/:id/upload-url` → signed URL; `PUT` file to Supabase; `POST …/activities/:id/submit` → 201 | Progress bar (`getByLabel('Upload progress')`), then **Response submitted.**; status **Submitted** | `lms.submissions` + `lms.submission_versions` (version 1, `file_path` set). Supabase Storage → `submissions` bucket has the file |
| 6 | Try submitting again | – | 409 | **You already submitted this activity.** | still 1 submission |
| 7 | **My Grades** | – | `GET /api/gradebook/mine` | Activity listed, not graded yet | – |

### 2.13 Student takes the quiz (Window C)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Open the quiz → **Start quiz** | `getByRole('button',{name:'Start quiz'})` | `GET /api/quizzes/:activityId`, `POST /api/quizzes/:activityId/attempts` | Timer runs; questions shown | `lms.quiz_attempts` row, `submitted_at` null |
| 2 | Answer some questions, reload the page, click **Resume quiz** | `getByRole('button',{name:'Resume quiz'})` | `PUT /api/quizzes/attempts/:attemptId/answers`, `GET /api/quizzes/attempts/:attemptId` | Answers still there | `lms.quiz_answers` rows |
| 3 | **Submit quiz** → confirm **Submit this quiz? You cannot change your answers afterwards.** | `getByLabel('<choice> (question 1)')`, `getByLabel('Your answer (question 3)')`, `getByRole('button',{name:'Submit quiz'})` | `POST /api/quizzes/attempts/:attemptId/submit`; `GET …/result` | **Quiz submitted.**; auto-graded part scored, short answer pending | `submitted_at` set, score |
| 4 | Second attempt, let the timer run out | – | auto submit | **Time is up. Your saved answers were submitted.** | – |
| 5 | Try a third attempt | – | – | **You have used all attempts.** | – |

### 2.14 Instructor grades, returns and reviews (Window B)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Dashboard **Review queue** shows the submission → **Review course** | `getByRole('button',{name:'Review course'})` | – | Workspace opens with **Submissions** | – |
| 2 | Download the student file | `getByRole('button',{name:'Download <file name>'})` | `GET …/submissions/:id/file` → signed URL | Same file downloads | – |
| 3 | **Return for revision**: comment, revision due in 2 days, **Send back for revision** | `getByRole('button',{name:'Return for revision'})`, `getByLabel('Revision comment')`, `getByLabel('Revision due')`, `getByRole('button',{name:'Send back for revision'})` | `POST …/submissions/:id/return` | **Returned for revision.** | submission status returned, `revision_due` set; student notification `kind='returned'` |
| 4 | Try to grade it now | – | 409 | **This submission is waiting for the student's revision.** | – |
| 5 | Window C: Activities → **Returned** → revise, confirm **Submit your revision? You can revise only once.** | `getByRole('button',{name:'Returned'})` | `POST …/submit` | **Response submitted.** | `submission_versions` version 2; version 1 still downloadable (`GET …/versions/1/file`) |
| 6 | Window B: score 120 (max 100) | `getByLabel('Score out of 100')` | 422 / client check | Rejected | – |
| 7 | Score 88, **Instructor feedback**, **Save grade** | `getByLabel('Instructor feedback')`, `getByRole('button',{name:'Save grade'})` | `PUT …/submissions/:id/grade` | **Grade saved.** | `lms.grades` + `lms.grade_history` row; student notification `kind='grade'` |
| 8 | Quiz → **Attempts** → enter points for the short answer → **Save review** | `getByRole('button',{name:'Attempts'})`, `getByLabel('Points for <prompt>')`, `getByRole('button',{name:'Save review'})` | `GET /api/quizzes/:activityId/attempts`, `PUT /api/quizzes/attempts/:attemptId/review` | **Review saved.** | attempt score updated; notification **Quiz reviewed** |
| 9 | Points above the question's max | – | client check | **Points cannot exceed N.** | – |
| 10 | Edit the quiz's maximum points now that attempts exist | – | 409 | **Points cannot change after students have started the quiz.** | – |
| 11 | **Deactivate activity** on a spare activity → confirm | `getByRole('button',{name:'Deactivate activity'})` | `PATCH …/activities/:id` | **Activity deactivated.** Students no longer see it; grades kept | `status='Inactive'` |

### 2.15 Gradebook, export and history (Window B)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | **Gradebook** → course | – | `GET /api/gradebook/courses/:id` | Student row: essay 88, quiz score, course % and PUP grade (1.00–5.00) | – |
| 2 | Change the essay score in the cell, leave the cell | `getByLabel('Score for QA1130 Student on QA1130 Essay 1')` | `PUT /api/gradebook/courses/:id/grades` | **Score saved.** | `grades` updated; new `grade_history` row |
| 3 | Type a score into the **quiz** cell | – | 422 | **Quiz scores come from attempts. Use quiz review instead.** | – |
| 4 | **History** for the student | `getByRole('button',{name:'History'})` | `GET …/history` | Panel **Grade history · QA1130 Student** with old → new scores | matches `grade_history` |
| 5 | Export CSV | export button | `GET …/export.csv` | **Gradebook exported.**; CSV opens in Excel with names, scores, final grade | – |
| 6 | Check the PUP mapping by hand: e.g. 74.5% → rounds to 75 → **3.00** | – | – | Matches the scale (1.00 best, 5.00 failing) | `SELECT * FROM lms.grade_scale` |

### 2.16 Attendance and analytics (Window B, then C)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | **Attendance** → course, today's date | `getByLabel('Course',{exact:true})`, `getByLabel('Session date')` | `GET /api/attendance/courses/:id?date=…` | Roster, each defaulting to Present | – |
| 2 | Set the student **Late**, remark "Traffic", **Save attendance** | `getByLabel('Attendance for QA1130 Student')`, `getByLabel('Remarks for QA1130 Student')`, `getByRole('button',{name:'Save attendance'})` | `PUT /api/attendance/courses/:id` | **Attendance saved.**; summary updates | `lms.attendance` row status `Late` |
| 3 | Pick tomorrow's date and save | – | 400 | **Attendance cannot be recorded for a future date.** | – |
| 4 | **Attendance summary** | – | `GET …/summary` | Present / Late / Absent / Excused counts | – |
| 5 | Window C: **My Attendance** | – | `GET /api/attendance/mine` | Shows Late + remark | – |
| 6 | Window B: **Analytics** → course | `getByLabel('Course',{exact:true})` | `GET /api/analytics/courses/:id` | Submission rate (`getByLabel(/Submission rate/)`), grade distribution, at-risk students | – |

### 2.17 Announcements (Window B → C, then A → C)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | B: **Announcements** → Course, Title, Message, tick **Pin to top**, **Post announcement** | `getByLabel('Course',{exact:true})`, `getByLabel('Title')`, `getByLabel('Message')`, `getByLabel('Pin to top')`, `getByRole('button',{name:'Post announcement'})` | `POST /api/announcements` → 201 | **Announcement posted.** with a Pinned badge | `lms.announcements`; student notification `kind='announcement'` |
| 2 | Post with empty title | – | client check | **Enter a title and a message.** | – |
| 3 | **Edit**, change text, **Save changes** | `getByRole('button',{name:'Edit'})`, `getByLabel('Edit announcement heading')`, `getByLabel('Edit announcement text')` | `PATCH /api/announcements/:id` | **Announcement updated.** | – |
| 4 | C: open Announcements, **View details** | `getByRole('button',{name:'View details'})` | `POST /api/announcements/:id/read` | Unread count drops | `lms.announcement_reads` row |
| 5 | C: **Unread** filter, then **Mark all read** | `getByRole('button',{name:'Unread'})` | `POST /api/announcements/read-all`, `GET /unread-count` | **All marked as read.**; **You have no unread announcements.** | – |
| 6 | A: post to **all courses** (University-wide) | – | `POST /api/announcements` | Every student gets it, including those not in your course | – |
| 7 | B: try to post University-wide (via API, see 4.2) | – | 403 | **Only administrators can post to all courses.** | – |
| 8 | B: **Deactivate**, then **Show inactive** and reactivate | `getByRole('button',{name:'Deactivate'})`, `getByRole('button',{name:'Show inactive'})` | `PATCH` | **Announcement deactivated.** / **Announcement reactivated.** | `status` |

### 2.18 Class discussions (C → B → A)

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | C: **Class Discussions** → **New thread**, Course, title, message, **Post thread** | `getByRole('button',{name:/New thread/})`, `getByLabel('Course',{exact:true})`, `getByLabel('Thread title')`, `getByLabel('Message')`, `getByRole('button',{name:'Post thread'})` | `POST /api/discussions` → 201 | **Thread posted.** | `lms.discussion_threads` |
| 2 | B: **View thread**, type a reply, **Post reply** | `getByRole('button',{name:'View thread'})`, `getByLabel('Your reply')`, `getByRole('button',{name:'Post reply'})` | `POST /api/discussions/:id/replies` | **Reply posted.** | reply row; C gets **New reply to your discussion** |
| 3 | B: **Pin**, **Lock** | `getByRole('button',{name:'Pin'})`, `getByRole('button',{name:'Lock'})` | `PATCH /api/discussions/:id` | **Thread pinned.**, **Thread locked.**; LOCKED badge | `pinned`, `locked` true |
| 4 | C: reply to the locked thread | – | 403 | **This thread is locked.** | – |
| 5 | C: **Edit** own thread title | `getByRole('button',{name:'Edit'})` | `PATCH` | **Thread updated.** (only the author can edit text) | – |
| 6 | B: **Hide** a reply, then **Show hidden** → **Unhide** | `getByRole('button',{name:'Hide'})`, `getByRole('button',{name:'Show hidden'})` | `PATCH /api/discussions/:id/replies/:replyId` | **Reply hidden.** / **Reply restored.** | `status` |
| 7 | C: **Delete** own reply → confirm | – | `PATCH` `{status:"Inactive"}` | **Delete this reply? It will no longer be visible.** → **Reply deleted.** | `status='Inactive'` (soft delete) |
| 8 | A: open Class Discussions | – | `GET /api/discussions` | Can read; any write gives **Administrators have read-only access to discussions.** | – |

### 2.19 Student sees results (Window C)

| # | Do | API | Expect |
|---|---|---|---|
| 1 | Bell: open it, click **Your work has been graded** | `GET /api/notifications`, `POST /api/notifications/:id/read` | Goes to Activities; unread count drops |
| 2 | Bell: mark all read | `POST /api/notifications/read-all` | Badge disappears; `getByRole('button',{name:'Notifications'})` (no unread count) |
| 3 | **Activities** → **Graded** filter | – | Essay shows 88 + feedback |
| 4 | **My Grades** | `GET /api/gradebook/mine` | **Category breakdown** and course grade match the instructor's gradebook exactly |
| 5 | **Dashboard** | – | **Latest grades** and **Upcoming activities** reflect the above |

### 2.20 Password reset by email (SMTP) – real inbox

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | Sign out (C) | profile menu → `getByRole('button',{name:/Sign out/})` | `POST /api/auth/logout` → 204 | Back to login | session row deleted |
| 2 | **Forgot password?** → student email → **Send reset link** | `getByRole('button',{name:'Forgot password?'})`, `getByRole('button',{name:/Send reset link/})` | `POST /api/auth/password-reset/request` → 202 | **If that account exists, a reset link has been sent.** | `lms.password_resets` row, `used_at` null, `expires_at` = now + 30 min |
| 3 | Same with an email that has no account | – | 202 | **Same message, about the same delay** (no account enumeration) | no row |
| 4 | Open your Gmail | – | – | Email **Reset your PUP LMS password** from `MAIL_FROM`, greets the student by name, link `http://localhost:8443/reset-password?token=…`. Check spam too. Arrives within ~1 minute | – |
| 5 | Request twice, use the **first** link | – | `POST …/confirm` → 400 | **This reset link is invalid or has expired.** (the second request cancels the first) | first row `used_at` set |
| 6 | Use the newest link: new password + different confirm | `getByLabel('New password')`, `getByLabel('Confirm new password')` | client check | **The two passwords do not match.** | – |
| 7 | Matching 12+ char passwords → submit | – | `POST /api/auth/password-reset/confirm` → 204 | **Password updated**; **Back to sign in** | `password_hash` changed; all the student's `sessions` deleted; `used_at` set |
| 8 | Click the same link again | – | 400 | Invalid/expired message | – |
| 9 | Old password → fail; new password → works | – | 401 / 200 | – | – |
| 10 | 4 reset requests for the same email within an hour | – | 4th → 429 | **Too many attempts. Try again later.** | – |

If no email arrives: check the API console for `password reset email failed`, check `SMTP_PORT`
(465 = SSL, 587 = STARTTLS), and that `SMTP_PASSWORD` is a Gmail **App Password**, not the normal
account password.

### 2.21 Settings and account lifecycle

| # | Do | Locator | API | Expect | DB |
|---|---|---|---|---|---|
| 1 | C: **Settings** → change **Full name** → **Save profile** | `getByLabel('Full name')`, `getByRole('button',{name:'Save profile'})` | `PUT /api/account/profile` | **Profile saved.**; header name updates | `users.name` |
| 2 | Empty name | – | client | **Enter your full name.** | – |
| 3 | Wrong **Current password** | `getByLabel('Current password')` | `PUT /api/account/password` → 400 | **Your current password is incorrect.** | – |
| 4 | New password = current | – | 400 | **Your new password must be different from the current one.** | – |
| 5 | Sign in as the student in a second browser too, then change password in the first | – | 200 | **Password changed. Other sessions were signed out.** Second browser is sent to login on its next action | other `sessions` deleted |
| 6 | Theme toggle in header | `getByRole('button',{name:/Switch to (dark|light) mode/})` | – | Whole app switches; survives reload | – |
| 7 | A: **Edit account QA1130 Student** → Status **Inactive** → confirm **Deactivate … ? Related academic records will be preserved.** | `getByRole('button',{name:'Edit account QA1130 Student'})`, `getByLabel('Status',{exact:true})` | `PUT /api/admin/accounts/:id` | **Account updated.**; student is signed out everywhere and cannot sign in (generic inactive message) | `status='Inactive'`; sessions gone; grades/submissions still present |
| 8 | Reactivate | – | same | Student can sign in; history intact | – |
| 9 | A: set a new password for the student via **New password (optional)** | `getByLabel('New password (optional)')` | same | Student must use the new password | `password_hash` changed |

---

## 3. Feature checklists by role

Things the story did not cover yet.

### 3.1 Administrator

| # | Do | API | Expect |
|---|---|---|---|
| 3.1.1 | **Overview** and **System Activity** (`View system activity`) | `GET /api/admin/dashboard` | Counts match `SELECT role, count(*) FROM lms.users GROUP BY role`; recent activity lists your QA actions; sign-in chart has bars for today |
| 3.1.2 | **Academic Progress** → **Choose course for academic progress** | dashboard data | Your course's averages and submission counts match the gradebook |
| 3.1.3 | **Bulk import** → Students → paste `name,email,password` + one row → **Preview (dry run)** | `POST /api/admin/import/students` (dry run) | **Preview ready: 1 would be created.** DB unchanged |
| 3.1.4 | Same → **Import** | same | **Imported 1 students.**; DB row exists |
| 3.1.5 | Import the same row again | same | Row listed as skipped with a reason |
| 3.1.6 | Import a password of 8 chars | same | Skipped/error: **Passwords must be 12 to 128 characters.** |
| 3.1.7 | Enrollments import `email,course_code` | `POST /api/admin/import/enrollments` | Imported; unknown course → skipped (**Students and courses must already exist.**) |
| 3.1.8 | Upload a CSV > 1 MB (`getByLabel('CSV file')`) | – | **That file is larger than 1 MB.** |
| 3.1.9 | Import with nothing chosen | – | **Choose a CSV file or paste CSV data first.** |
| 3.1.10 | Lists: **Previous** / **Next** pagination (`getByLabel('Pagination')`), **Filter by course**, **Filter by student**, **Search enrollments** | `GET /api/admin/enrollments?...` | Paging and filters correct; **No matching enrollments.** when empty |
| 3.1.11 | Course with an inactive instructor | `POST /api/admin/courses` | **Choose an active instructor.** |
| 3.1.12 | Enroll into an inactive course | `POST /api/admin/enrollments` | **Choose an active student and course.** |
| 3.1.13 | Analytics page for any course | `GET /api/analytics/courses/:id` | Works for admin across all courses |
| 3.1.14 | Attendance via API | `PUT /api/attendance/...` | **Administrators have read-only access to attendance.** |

### 3.2 Instructor

| # | Do | API | Expect |
|---|---|---|---|
| 3.2.1 | Sidebar **My Courses** | – | Scrolls to the course list on the dashboard |
| 3.2.2 | **Refresh course** in the workspace | `GET /api/learning/courses/:id` | Reloads without losing the selected activity |
| 3.2.3 | Activity with submission type **File upload** only; student tries text only | `POST …/submit` | **Attach a file before submitting.** |
| 3.2.4 | **Text response** only; student tries a file | `POST …/upload-url` | **This activity does not accept file submissions.** |
| 3.2.5 | Lower max points below an awarded grade | `PUT …/activities/:id` | **The maximum score cannot be lower than a grade already awarded.** |
| 3.2.6 | Calendar → **Add study event** (see 3.4) | `POST /api/calendar/events` | Works for instructors too |
| 3.2.7 | **Term filter** on the dashboard / courses | `GET /api/terms/current`, then `GET /api/learning?termId=…` | Only courses of the chosen term |
| 3.2.8 | Open another instructor's course id in the API | `GET /api/learning/courses/<other id>` | **This record is unavailable in your workspace.** |

### 3.3 Student

| # | Do | API | Expect |
|---|---|---|---|
| 3.3.1 | Let an activity's due date pass, then try to submit | `POST …/submit` | **The activity deadline has passed.** (late work is blocked by policy) |
| 3.3.2 | Returned work after the revision due date | same | **The revision deadline has passed.** |
| 3.3.3 | **Learning Materials** → **Filter materials by course** → **View course** | `GET /api/learning` | Only https material links; opening goes to the course page |
| 3.3.4 | Course page tabs (Overview, Materials, Activities…) | – | Each tab loads; **No course description has been provided.** when empty |
| 3.3.5 | Global search: type 1 character, then `QA1130` | `GET /api/search?q=…` | 1 char → nothing / **Search text must be 2 to 100 characters.**; 2+ chars → grouped results (courses, materials, activities…); Enter/arrow keys work |
| 3.3.6 | Dashboard buttons: **All activities**, **Open course activities**, **My grades**, **All courses** | – | Each lands on the right page |
| 3.3.7 | Deactivated enrollment (2.7.2) | `GET /api/learning` | The course disappears from all student pages; no notifications for it |

### 3.4 Shared tools (Student and Instructor)

| Tool | Steps | API | Expect / DB |
|---|---|---|---|
| **Calendar** | **Add study event** → `getByLabel('Event title')`, `getByLabel('Starts')`, `getByLabel('Ends')`, `getByLabel('Event type')` (Study/Reminder/Personal), `getByLabel('Course')`, `getByLabel('Notes')` → **Save event** | `GET /api/calendar`, `POST /api/calendar/events` | **Event added.**; `lms.calendar_events` |
| | End before start | – | **The event cannot end before it starts.** |
| | Click event → edit → save; **Delete event** | `PATCH` / `DELETE /api/calendar/events/:id` | **Event updated.** / **Event deleted.** |
| | Views **Month / Week / Agenda**, **Previous**, **Next**, **Today** | – | Activity due dates show as read-only entries; submitted ones marked **Submitted** |
| | Admin opens calendar via API | `GET /api/calendar` | **The calendar is available to students and instructors.** |
| **Study Planner** | `getByLabel('Task')`, `getByLabel('Due date')`, `getByLabel('Course')` → **Add task** | `POST /api/planner` | **Task added.**; `lms.planner_tasks` |
| | **Mark … done**, **Move … up/down**, **Edit …** → **Save task**, **Delete …** | `PATCH /api/planner/:id`, `PUT /api/planner/order`, `DELETE` | **Task completed.**, **Task order saved.**, **Task updated.**, **Task deleted.** |
| | Empty task | – | **Enter a task.** |
| | **Upcoming deadlines** panel | – | Lists real activity due dates; clicking opens the course |
| **My Notes** | **New note** → `getByLabel('Note title')`, `getByLabel('Note body')`, `getByLabel('Course')` → **Save note** | `POST /api/notes` | **Note created.**; `lms.notes` |
| | **Edit <title>**, **Bookmark note** / **Remove bookmark**, **Bookmarked** filter, **Search notes**, subject filter, **Delete note** | `PATCH` / `DELETE /api/notes/:id` | **Note saved.**, **Note bookmarked.**, **Bookmark removed.**, **Note deleted.** |
| **Help & Support** | **Search help** `gradebook` | – | Matching topics; nonsense → **No matching help topics** |
| **Notifications** | covered in 2.10.6 and 2.19 | – | – |

---

## 4. Access control and security

### 4.1 Pages per role

Type each URL in the address bar while signed in as the role. A page not allowed for the role must
send you to that role's dashboard.

| URL | Student | Instructor | Admin |
|---|---|---|---|
| `/admin` | → `/dashboard` | → `/instructor` | ✅ |
| `/instructor`, `/gradebook`, `/analytics` | → `/dashboard` | ✅ | `/analytics` ✅, others → `/admin` |
| `/grades`, `/activities`, `/materials`, `/courses` | ✅ | → `/instructor` | → `/admin` |
| `/attendance` | ✅ (My Attendance) | ✅ (Attendance) | → `/admin` |
| `/settings`, `/help`, `/announcements` | ✅ | ✅ | ✅ |

### 4.2 API calls that must be refused

Run these from Playwright `page.request` (or DevTools console) **while signed in as the role on the
left**. Always send `X-LMS-Request: 1` on writes so you test the role check, not the CSRF check.

| As | Call | Expect |
|---|---|---|
| Signed out | `GET /api/learning` | 401 **Sign in to continue.** |
| Student | `GET /api/admin/dashboard` | 403 **Administrator access is required.** |
| Instructor | `POST /api/admin/accounts` | 403 **Administrator access is required.** |
| Student | `POST /api/learning/courses/:id/activities` | 403 **Instructor access is required.** |
| Student | `GET /api/gradebook/courses/:id` | 403 **Staff access is required.** |
| Instructor | `GET /api/gradebook/mine` | 403 **Student access is required.** |
| Student | `GET /api/analytics/courses/:id` | 403 **Instructor or administrator access is required.** |
| Student | `POST /api/announcements` | 403 **Staff access is required to post announcements.** |
| Instructor | `POST /api/announcements` with no course (all courses) | 403 **Only administrators can post to all courses.** |
| Admin | `POST /api/quizzes/:id/attempts` | 403 **Quizzes are available to students and instructors.** |
| Student | `GET /api/quizzes/:id/questions` | 403 **This action is for the course instructor.** |
| Student (enrolled or not) | `GET /api/learning/courses/:id` | 403 **Staff access is required.** (course detail is staff-only; students read their courses from `GET /api/learning`) |
| Student not enrolled | `GET /api/discussions/:id` of a thread in another course | 404 unavailable |
| Student | download another student's submission file | 404 unavailable |
| Anyone | any POST **without** `X-LMS-Request: 1` | 403 **Request could not be verified.** |
| Anyone | body with an extra field, e.g. `{"name":"x","role":"Administrator"}` to `PUT /api/account/profile` | 400 **Check the required fields and try again.** Role unchanged in DB |
| Anyone | body over 32 KB, e.g. a 40 000-character name to `PUT /api/account/profile` | 413. Some routes allow more on purpose: notes 256 KB, attendance 128 KB, planner order 64 KB, CSV import about 2 MB |

### 4.3 Rate limits (do these last; they lock you out for ~5–60 minutes)

| Endpoint | Limit | Message |
|---|---|---|
| `POST /auth/login` | 15 per IP / 5 min; 10 failures per account+IP; 50 failures per account | **Too many sign-in attempts. Try again in a few minutes.** |
| `POST /auth/instructor-registration` | 8 per IP / 5 min | **Too many registration attempts. Try again in a few minutes.** |
| `POST /auth/password-reset/request` | 5 per IP / 15 min; 3 per email / hour | **Too many attempts. Try again later.** |
| `POST /auth/password-reset/confirm` | 10 per IP / 15 min | same |
| `POST …/upload-url` | per user | **Too many upload attempts. Try again in a few minutes.** |

Limits live in API memory: restarting the API clears them.

### 4.4 Other checks

- Cookie `pup_session` is `HttpOnly`, `SameSite=Lax` (DevTools → Application → Cookies).
- Every `/api` response has `Cache-Control: no-store`.
- Paste `<script>alert(1)</script>` into a note, a discussion, an announcement and a course
  description. It must show as text, never run.
- After **Sign out**, the browser Back button must not show private data; any action returns you to
  login.
- Login error never says whether the email exists.

---

## 5. API coverage matrix

All endpoints are under `/api` (except `GET /health`). **Role**: A = Administrator, I = Instructor,
S = Student, – = public. **Step** = where this guide exercises it.

### Auth and account

| Method | Path | Role | Step |
|---|---|---|---|
| GET | `/health` | – | 1.1 |
| GET | `/health/database` | – | 1.2 |
| POST | `/auth/instructor-registration` | – | 2.2 |
| GET | `/auth/session` | any | every page load |
| POST | `/auth/login` | – | 2.1, 2.4, 2.8 |
| POST | `/auth/logout` | any | 2.20.1 |
| POST | `/auth/password-reset/request` | – | 2.20 |
| POST | `/auth/password-reset/confirm` | – | 2.20 |
| PUT | `/account/profile` | any | 2.21 |
| PUT | `/account/password` | any | 2.21 |

### Administration

| Method | Path | Role | Step |
|---|---|---|---|
| GET | `/admin/dashboard` | A | 1.3, 3.1.1 |
| GET | `/admin/accounts` | A | 2.3, 2.6 |
| POST | `/admin/accounts` | A | 2.6 |
| PUT | `/admin/accounts/:id` | A | 2.21.7–9 |
| PATCH | `/admin/accounts/:id/instructor-approval` | A | 2.3 |
| GET | `/admin/courses` | A | 2.5 |
| POST | `/admin/courses` | A | 2.5 |
| PUT | `/admin/courses/:id` | A | 2.5.5 |
| GET | `/admin/enrollments` | A | 2.7, 3.1.10 |
| POST | `/admin/enrollments` | A | 2.7 |
| PATCH | `/admin/enrollments/:id` | A | 2.7.2–3 |
| POST | `/admin/import/students` | A | 3.1.3–6 |
| POST | `/admin/import/enrollments` | A | 3.1.7 |
| GET | `/admin/terms` | A | 2.1 |
| POST | `/admin/terms` | A | 2.1.4 |
| PUT | `/admin/terms/:id` | A | 2.1.6 |
| POST | `/admin/terms/:id/current` | A | 2.1.7 |
| GET | `/terms/current` | any | 3.2.7 |

### Learning, submissions, files

| Method | Path | Role | Step |
|---|---|---|---|
| GET | `/learning` | I, S | 2.4, 2.8 |
| GET | `/learning/courses/:id` | I, S (A read) | 2.10.1 |
| POST | `/learning/courses/:id/activities` | I | 2.10, 2.11 |
| PUT | `/learning/courses/:id/activities/:activityId` | I | 2.10.5, 3.2.5 |
| PATCH | `/learning/courses/:id/activities/:activityId` | I | 2.14.11 |
| POST | `/learning/courses/:id/activities/:activityId/upload-url` | S | 2.12.5 |
| POST | `/learning/courses/:id/activities/:activityId/submit` | S | 2.12, 2.14.5 |
| GET | `…/submissions/:submissionId/file` | I, owner S | 2.14.2 |
| GET | `…/submissions/:submissionId/versions/:versionNo/file` | I, owner S | 2.14.5 |
| PUT | `…/submissions/:submissionId/grade` | I | 2.14.7 |
| POST | `…/submissions/:submissionId/return` | I | 2.14.3 |

### Quizzes

| Method | Path | Role | Step |
|---|---|---|---|
| GET | `/quizzes/:activityId/questions` | I | 2.11.2 |
| POST | `/quizzes/:activityId/questions` | I | 2.11.3–5 |
| PATCH | `/quizzes/:activityId/questions/:questionId` | I | 2.11.8–9 |
| PUT | `/quizzes/:activityId/questions/order` | I | 2.11.7 |
| GET | `/quizzes/:activityId/attempts` | I | 2.14.8 |
| PUT | `/quizzes/attempts/:attemptId/review` | I | 2.14.8 |
| GET | `/quizzes/:activityId` | S | 2.13.1 |
| POST | `/quizzes/:activityId/attempts` | S | 2.13.1 |
| GET | `/quizzes/attempts/:attemptId` | S | 2.13.2 |
| PUT | `/quizzes/attempts/:attemptId/answers` | S | 2.13.2 |
| POST | `/quizzes/attempts/:attemptId/submit` | S | 2.13.3 |
| GET | `/quizzes/attempts/:attemptId/result` | S | 2.13.3 |

### Grading, attendance, analytics

| Method | Path | Role | Step |
|---|---|---|---|
| GET | `/gradebook/courses/:id` | I (A read) | 2.15.1 |
| PUT | `/gradebook/courses/:id/categories` | I | 2.9 |
| PATCH | `/gradebook/courses/:id/activities/:activityId` | I | 2.15 (move activity to another category) |
| PUT | `/gradebook/courses/:id/grades` | I | 2.15.2–3 |
| GET | `/gradebook/courses/:id/history` | I | 2.15.4 |
| GET | `/gradebook/courses/:id/export.csv` | I | 2.15.5 |
| GET | `/gradebook/mine` | S | 2.12.7, 2.19.4 |
| GET | `/attendance/courses/:id` | I (A read) | 2.16.1 |
| PUT | `/attendance/courses/:id` | I | 2.16.2–3 |
| GET | `/attendance/courses/:id/summary` | I, A | 2.16.4 |
| GET | `/attendance/mine` | S | 2.16.5 |
| GET | `/analytics/courses/:id` | I, A | 2.16.6, 3.1.13 |

### Communication and personal tools

| Method | Path | Role | Step |
|---|---|---|---|
| GET | `/announcements` | any | 2.17 |
| GET | `/announcements/unread-count` | any | 2.17.5 |
| POST | `/announcements` | I (course), A (any) | 2.17.1, 2.17.6 |
| PATCH | `/announcements/:id` | author / A | 2.17.3, 2.17.8 |
| POST | `/announcements/read-all` | any | 2.17.5 |
| POST | `/announcements/:id/read` | any | 2.17.4 |
| GET | `/discussions` | any | 2.18 |
| GET | `/discussions/:id` | any | 2.18.2 |
| POST | `/discussions` | I, S | 2.18.1 |
| POST | `/discussions/:id/replies` | I, S | 2.18.2, 2.18.4 |
| PATCH | `/discussions/:id` | author / moderator | 2.18.3, 2.18.5 |
| PATCH | `/discussions/:id/replies/:replyId` | author / moderator | 2.18.6–7 |
| GET | `/notifications` | any | 2.10.6, 2.19 |
| POST | `/notifications/read-all` | any | 2.19.2 |
| POST | `/notifications/:id/read` | any | 2.19.1 |
| GET | `/search` | any | 3.3.5 |
| GET | `/calendar` | I, S | 3.4 |
| POST | `/calendar/events` | I, S | 3.4 |
| PATCH | `/calendar/events/:id` | owner | 3.4 |
| DELETE | `/calendar/events/:id` | owner | 3.4 |
| GET | `/notes` | any | 3.4 |
| POST | `/notes` | any | 3.4 |
| PATCH | `/notes/:id` | owner | 3.4 |
| DELETE | `/notes/:id` | owner | 3.4 |
| GET | `/planner` | any | 3.4 |
| POST | `/planner` | any | 3.4 |
| PUT | `/planner/order` | owner | 3.4 |
| PATCH | `/planner/:id` | owner | 3.4 |
| DELETE | `/planner/:id` | owner | 3.4 |

Quick check that the matrix is still complete after code changes:

```bash
grep -rnE "\.(get|post|put|patch|delete)(<[^>]*>)?\(" apps/api/src/modules apps/api/src/app.ts | grep -v test | wc -l
```

---

## 6. User scenarios (how it feels)

Do each scenario as the person described, in one sitting, **without reading this guide's steps**.
Write down every moment of hesitation, confusion or annoyance. Those are design bugs even when the
feature "works".

For each scenario record:

- **Time to finish** and **number of wrong clicks**.
- **Feeling** at each stage: 😀 confident · 😐 unsure · 😟 confused · 😡 frustrated.
- **Where they looked first** for the next action, and whether it was there.

### 6.1 Ana, first-year student, on her phone between classes

> Ana got her account from the registrar. She is on mobile data, in a jeepney, with 10 minutes
> before her essay is due. She is anxious about missing the deadline.

| Stage | What she does | What she needs to feel | Watch for |
|---|---|---|---|
| Sign in | Types her email and password on a phone keyboard | 😀 "I'm in." | Is the password toggle easy to hit? Does the keyboard cover the button? (Test on Playwright `mobile` project / Pixel 7) |
| Find the essay | Dashboard → Upcoming activities | 😀 "There it is, due today." | Is the due time clear and in Manila time? Is "due today" visually urgent? |
| Attach a photo of her handwritten work | Attach file → camera photo (6 MB) | 😐 → 😀 | Does the progress bar move? Does she know it is uploading on slow data? |
| Submit | Confirm dialog "Each activity accepts one submission" | 😟 "Wait, only once?" | Is that warning shown **before** she starts typing, or only at the end? |
| After | Status "Submitted" | 😀 "Safe." | Is there a clear receipt (time submitted)? |
| Deadline passes mid-upload | – | 😡 if the error is vague | Message must say **The activity deadline has passed.**, not a generic error |

### 6.2 Mr. Reyes, newly hired instructor, signing up

> He was told "go to the LMS and request access". He is not technical and is worried about doing it
> wrong in front of the department.

| Stage | What he does | Feeling | Watch for |
|---|---|---|---|
| Login page | Looks for "Sign up" | 😐 | Is **Request instructor access** easy to spot? It is a small text button at the bottom |
| Fills the form | Name, email, password | 😐 | Does he know the 12-character minimum **before** submitting? |
| Submits | Sees "If this email is available, your request will appear in administrator review." | 😟 "If it's available? Did it work?" | Wording is cautious for security reasons; does it reassure him enough? |
| Next morning | Tries to sign in before approval | 😡 "Incorrect or inactive? I just made it!" | Pending accounts get the same message as wrong passwords. Consider a "Your request is still being reviewed" path, or tell him at sign-up to wait for the admin |
| After approval | Nobody tells him | 😐 | **No approval email exists** (see 0.6). How does he know to try again? |
| First login | Empty dashboard until a course is assigned | 😐 "Now what?" | Is there guidance like "An administrator will assign your courses"? |

### 6.3 Ms. Santos, instructor, grading 45 essays on a Sunday night

> She is tired and wants to grade fast without losing work.

| Stage | Feeling | Watch for |
|---|---|---|
| Review queue → Review course | 😀 | Does the queue show how many are waiting? |
| Open each submission, download the file | 😐 | How many clicks per student? Does the list keep its scroll position after saving a grade? |
| Save grade | 😀 | Toast **Grade saved.** visible but not blocking the next student |
| Accidentally types 880 instead of 88 | 😟 | Is it caught before saving? |
| Return one for revision | 😐 | Is it obvious that a revision due date is required? |
| Gradebook export for the department | 😀 | Does the CSV open cleanly in Excel (names with ñ, commas)? |

### 6.4 Sir Cruz, administrator, start of semester

> Has 300 students in a spreadsheet and 12 instructors to set up before Monday.

| Stage | Feeling | Watch for |
|---|---|---|
| Create term, set current | 😀 | Is "current term" clearly explained? |
| Bulk import 300 students | 😐 → 😀 | Preview first: does it list exactly which rows will fail and why? |
| Approve pending instructors | 😀 | Are pending requests visible from **Overview**, or only inside User Management? (Currently only in User Management) |
| Create 12 courses one by one | 😟 | There is no course CSV import. Note how long it takes |
| Enroll 300 students | 😐 | Enrollment CSV with `email,course_code`. Is the format discoverable from the screen? |
| A student says "I can't log in" | 😟 | Can he find the student, see status, and set a new password in under a minute? |

### 6.5 Jun, student who forgot his password

| Stage | Feeling | Watch for |
|---|---|---|
| Clicks **Forgot password?** | 😀 | – |
| "If that account exists, a reset link has been sent." | 😐 | Does he know to check spam? |
| Email arrives | 😀 | Sender name looks trustworthy (`MAIL_FROM`), not like phishing |
| Clicks the link 40 minutes later | 😡 | "invalid or has expired". Does the page offer to send a new link? |
| Sets the new password | 😀 | Is the "Password updated" screen clear about signing in again? |

### 6.6 Design signals to log

Write these as ⚠️ even if the function passes:

- A toast disappears before you can read it.
- A button stays clickable while saving (double-submit risk).
- A spinner with no text for more than 2 seconds.
- Any page that does not survive **F5** (lost form input, wrong page).
- Text cut off or overlapping at 360 px wide (phone) or 1366 px (school laptop).
- Dark mode: unreadable text or invisible borders.
- Dates not in Manila time, or ambiguous (05/06 — May or June?).
- An empty state with no hint of what to do next.
- Error messages that blame the user or use technical words ("Invalid request.").
- Keyboard only: can you reach and press every button with Tab/Enter? Is focus visible?

---

## 7. Reporting bugs and cleaning up

### 7.1 Bug report template

```
Title:        [Role] [Page] short description
Step:         2.14.7 (from QA_GUIDE.md)
Account:      QA1130 Instructor
Did:          clicked Save grade with 88
Expected:     toast "Grade saved.", row in lms.grades
Actual:       red toast "The database is temporarily unavailable. Try again."
API:          PUT /api/learning/courses/…/grade → 503 (copy the response body)
DB check:     no row in lms.grades
Screenshot:   attached
Browser/size: Chrome 131, 1366×768, dark mode
Severity:     Blocker / Major / Minor / Design
```

### 7.2 Cleanup

The app soft-deletes almost everything (status `Inactive`) so academic records are kept. To tidy up
after a run:

1. Admin → deactivate the `QA1130` enrollments, course, student and instructor accounts in the UI.
2. Leave the rows in the database unless the team agrees to delete them. If they do, delete
   children first (submissions, grades, attempts, notifications, enrollments) or use the person who
   owns the database, because foreign keys protect academic records.
3. Delete uploaded test files from the Supabase `submissions` bucket if you uploaded large ones.

### 7.3 Known, intentional behaviour (not bugs)

- Students cannot register themselves; only admins create students (UI or CSV).
- Instructor sign-up always shows the same message, even for an existing email.
- Pending, rejected and deactivated accounts get the same sign-in error as a wrong password.
- Late submissions are blocked; there is no late penalty mode.
- A returned assignment can be resubmitted **once**, until the revision due date.
- Quizzes: the highest attempt counts.
- Course grade: ungraded and returned items are left out (not counted as zero); empty categories are
  skipped and the weights re-balanced.
- Administrators can read discussions and attendance but cannot write to them.
- Only the password reset sends email. Everything else is an in-app notification.
- A rejected instructor cannot be re-approved from **Edit account**; the person must register again
  with a different email, or the database owner resets the row.
