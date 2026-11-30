# Architecture

[Back to index](README.md)

## Tech Stack

Versions are those locked in `pnpm-lock.yaml` and installed during our test run.

| Layer | Technology | Version |
| --- | --- | --- |
| Frontend framework | React with TypeScript | React 19.2.4, TypeScript 5.9.3 |
| Frontend build tool | Vite | 8.0.5 |
| Styling | Tailwind CSS plus custom CSS (PUP maroon and gold, light and dark themes) | Tailwind 4.2.2 |
| Icons | Lucide React | 1.70.0 |
| Backend API | Fastify on Node.js | Fastify 5.12.8, Node.js 22 |
| Database | PostgreSQL (hosted on Supabase), accessed with `pg` | pg 8.23.1 |
| File storage | Supabase Storage, private `submissions` bucket | not a library; used through its HTTP API |
| Email | Nodemailer over SMTP (used for password reset only) | 7.0.13 |
| Password hashing | Node.js built-in `scrypt` | built in |
| Package manager | pnpm workspaces (through Corepack) | 10.34.3 |
| Code quality | ESLint, Oxfmt | ESLint 10.14.0 |
| Testing | Vitest, React Testing Library, Playwright | Vitest 5.1.0, Playwright 1.65.0 |
| CI | GitHub Actions workflow `Checks` | runs on every push and pull request |
| Design origin | The first commit came from Figma Make (`.figma/` folder) | |

## System Architecture

The system is a three-tier web application:

1. **Presentation tier:** a React single-page application built with Vite. It decides which pages each role may see and redirects users to their own dashboard when they open a page their role cannot use.
2. **Application tier:** a Fastify REST API under `/api`. Each domain is a module (auth, admin, learning, quizzes, gradebook, attendance, announcements, discussions, calendar, planner, notes, notifications, search, analytics, terms, account, password reset). The API checks the session cookie and the user's role on every request. Write requests must carry the header `x-lms-request: 1` as protection against cross-site requests.
3. **Data tier:** a PostgreSQL database (schema `lms`) hosted on Supabase, plus a private Supabase Storage bucket for submitted files. Email goes out through an SMTP server.

During development, Vite forwards `/api` calls to the API server, so the browser only talks to one address.

```mermaid
flowchart LR
  subgraph Client["Browser"]
    UI["React SPA (Vite)<br/>Student / Instructor / Administrator pages"]
  end
  subgraph Server["Fastify API (Node.js 22)"]
    AUTH["Auth and sessions<br/>(cookie pup_session)"]
    MOD["Modules: admin, learning, quizzes,<br/>gradebook, attendance, announcements,<br/>discussions, calendar, planner, notes,<br/>notifications, search, analytics, terms"]
    GRADE["Grade computation<br/>(weighted categories, PUP scale)"]
  end
  DB[("PostgreSQL on Supabase<br/>schema lms")]
  ST[("Supabase Storage<br/>private bucket: submissions")]
  SMTP["SMTP server<br/>(password reset email)"]

  UI -- "HTTPS /api (JSON)" --> AUTH
  AUTH --> MOD
  MOD --> GRADE
  MOD --> DB
  GRADE --> DB
  MOD -- "signed upload and download URLs" --> ST
  UI -- "file upload with signed URL" --> ST
  MOD --> SMTP
```

Security measures in the code:

- Passwords are hashed with `scrypt` and must be 12 to 128 characters.
- Sessions are random tokens stored as SHA-256 hashes in `lms.sessions`; the cookie is HttpOnly and SameSite=Lax.
- Sign-in and registration are rate limited per IP address and per account.
- Row Level Security is turned on for every table, and the API is the only client of the database.

**TODO:** confirm with the group how and where the system is deployed for the demo (the repository has no hosting configuration besides the Figma Make files).

## Data Model

All tables are in the PostgreSQL schema `lms`, created by the numbered migrations in `apps/api/migrations/` (001 to 009). Every table has Row Level Security enabled. Primary keys are UUIDs unless stated otherwise.

### Core tables

**users**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| name | text | Required |
| email | text | Unique, stored in lower case |
| password_hash | text | scrypt hash |
| role | text | Administrator, Instructor or Student |
| status | text | Active or Inactive |
| instructor_approval | text | Pending, Approved or Rejected (instructors only) |
| created_at, updated_at, last_login_at | timestamptz | |

**terms**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| name | text | For example "1st Sem AY 2026-2027" |
| starts_on, ends_on | date | ends_on must be after starts_on |
| is_current | boolean | The current term |

**courses**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| course_code | text | Unique, upper case |
| course_name, description | text | |
| instructor_id | uuid | FK to users, must be an Instructor |
| term_id | uuid | FK to terms (optional) |
| status | text | Active or Inactive |

**enrollments**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| student_id | uuid | FK to users, must be a Student |
| course_id | uuid | FK to courses |
| enrollment_date | timestamptz | |
| status | text | Active or Inactive |
| | | Unique per (student_id, course_id) |

**grade_categories**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| course_id | uuid | FK to courses |
| name | text | Unique per course (default Activities, Quizzes, Exams) |
| weight_percent | numeric | 0 to 100 |
| position | integer | Display order |

**activities**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| course_id | uuid | FK to courses |
| category_id | uuid | FK to grade_categories in the same course |
| title, description | text | |
| kind | text | assignment or quiz |
| due_date | timestamptz | Optional |
| max_points | numeric | Default 100 |
| submission_type | text | text, file or both |
| material_url | text | Must start with https:// |
| time_limit_minutes | integer | Quizzes only, 1 to 600 |
| attempts_allowed | integer | 1 to 10 (quizzes), otherwise 1 |
| status | text | Active or Inactive |

**submissions**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| activity_id, course_id | uuid | FK to activities |
| student_id | uuid | FK to enrollments (student must be enrolled) |
| submission_content | text | Text answer |
| file_reference, file_name, file_size, file_type | text / integer | Path in the private bucket; file up to 20 MB |
| quiz_attempt_id | uuid | FK to quiz_attempts (quiz submissions) |
| status | text | Submitted, Returned or Graded |
| returned_at, return_comment, returned_by, revision_due_at | | Return for revision |
| revision_count | integer | 0 or 1 |
| | | Unique per (activity_id, student_id) |

**submission_versions**: earlier versions of a submission (version_no, content, file details, return comment), FK to submissions.

**grades**

| Field | Type | Notes |
| --- | --- | --- |
| id | uuid | Primary key |
| student_id, activity_id | uuid | FK to submissions |
| course_id | uuid | FK to activities and enrollments |
| instructor_id | uuid | FK to users, must be an Instructor |
| grade | numeric | 0 or more |
| feedback | text | Up to 5,000 characters |
| graded_at | timestamptz | |

**grade_history**: every grade change (old_grade, new_grade, old_feedback, new_feedback, changed_by, changed_at), FK to grades and users.

**grade_scale**: the PUP scale, keyed by min_percent. Seeded values: 97% = 1.00, 94% = 1.25, 91% = 1.50, 88% = 1.75, 85% = 2.00, 82% = 2.25, 79% = 2.50, 76% = 2.75, 75% = 3.00, below 75% = 5.00.

### Quiz tables

| Table | Key fields | Relations |
| --- | --- | --- |
| quiz_questions | id, kind (multiple_choice, true_false, short_answer), prompt, choices (json), answer (json), points, position, status | FK activity_id to activities |
| quiz_attempts | id, attempt_no, started_at, submitted_at, auto_score, needs_review | FK to activities and enrollments |
| quiz_answers | (attempt_id, question_id) primary key, answer (json), max_points, points_awarded | FK to quiz_attempts and quiz_questions |

### Communication and personal tools

| Table | Key fields | Relations |
| --- | --- | --- |
| announcements | id, title, body, pinned, status | FK course_id to courses (empty means all courses), FK author_id to users |
| announcement_reads | (announcement_id, user_id) primary key, read_at | FK to announcements and users |
| discussion_threads | id, title, body, pinned, locked, status, last_activity_at | FK to courses and users |
| discussion_replies | id, body, status | FK to discussion_threads and users |
| notifications | id, kind (announcement, activity, grade, returned, discussion_reply, system), title, body, link, read_at | FK user_id to users |
| calendar_events | id, title, notes, starts_at, ends_at, kind (study, reminder, personal) | FK owner_id to users, optional FK to courses |
| planner_tasks | id, title, due_date, done, position | FK owner_id to users, optional FK to courses |
| notes | id, title, body, bookmarked | FK owner_id to users, optional FK to courses |
| attendance | (course_id, student_id, session_date) primary key, status (Present, Late, Absent, Excused), remarks, recorded_by | FK to enrollments and users |

### System tables

| Table | Key fields | Purpose |
| --- | --- | --- |
| sessions | token_hash (primary key), user_id, expires_at | Signed-in sessions |
| password_resets | token_hash (primary key), user_id, expires_at, used_at | One-time reset links |
| schema_migrations | version, applied_at | Which migrations have run |

### ER diagram (main entities)

```mermaid
erDiagram
  USERS ||--o{ COURSES : "teaches (instructor)"
  TERMS ||--o{ COURSES : "groups"
  USERS ||--o{ ENROLLMENTS : "enrolls (student)"
  COURSES ||--o{ ENROLLMENTS : "has"
  COURSES ||--o{ GRADE_CATEGORIES : "weights"
  COURSES ||--o{ ACTIVITIES : "contains"
  GRADE_CATEGORIES ||--o{ ACTIVITIES : "classifies"
  ACTIVITIES ||--o{ SUBMISSIONS : "receives"
  ENROLLMENTS ||--o{ SUBMISSIONS : "makes"
  SUBMISSIONS ||--o{ SUBMISSION_VERSIONS : "keeps"
  SUBMISSIONS ||--o| GRADES : "graded as"
  GRADES ||--o{ GRADE_HISTORY : "logs"
  ACTIVITIES ||--o{ QUIZ_QUESTIONS : "has"
  ACTIVITIES ||--o{ QUIZ_ATTEMPTS : "attempted in"
  ENROLLMENTS ||--o{ QUIZ_ATTEMPTS : "takes"
  QUIZ_ATTEMPTS ||--o{ QUIZ_ANSWERS : "contains"
  QUIZ_QUESTIONS ||--o{ QUIZ_ANSWERS : "answered by"
  ENROLLMENTS ||--o{ ATTENDANCE : "records"
  COURSES ||--o{ ANNOUNCEMENTS : "posts"
  USERS ||--o{ ANNOUNCEMENTS : "writes"
  COURSES ||--o{ DISCUSSION_THREADS : "hosts"
  DISCUSSION_THREADS ||--o{ DISCUSSION_REPLIES : "has"
  USERS ||--o{ NOTIFICATIONS : "receives"
  USERS ||--o{ CALENDAR_EVENTS : "owns"
  USERS ||--o{ PLANNER_TASKS : "owns"
  USERS ||--o{ NOTES : "owns"
  USERS ||--o{ SESSIONS : "signs in"

  USERS {
    uuid id PK
    text email
    text role
    text status
  }
  COURSES {
    uuid id PK
    text course_code
    uuid instructor_id FK
    uuid term_id FK
  }
  ENROLLMENTS {
    uuid id PK
    uuid student_id FK
    uuid course_id FK
  }
  ACTIVITIES {
    uuid id PK
    uuid course_id FK
    text kind
    timestamptz due_date
    numeric max_points
  }
  SUBMISSIONS {
    uuid id PK
    uuid activity_id FK
    uuid student_id FK
    text status
  }
  GRADES {
    uuid id PK
    uuid activity_id FK
    uuid student_id FK
    numeric grade
  }
```

## API

A route-by-route API reference is not covered yet. The API modules and request checks are described under System Architecture above.

[Back to index](README.md)
