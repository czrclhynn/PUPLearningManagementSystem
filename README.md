<div align="center">

<img src="public/favicon.svg" alt="PUP Learning Portal logo" width="96" height="96" />

# PUP Learning Portal

**Learning built around your academic journey.**

A learning management system for the Polytechnic University of the Philippines that puts courses, deadlines, grades and the campus community in one place.

![React](https://img.shields.io/badge/React-19-800000?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-800000?style=flat-square&logo=typescript&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-800000?style=flat-square&logo=fastify&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-800000?style=flat-square&logo=postgresql&logoColor=white)
![Tested with Vitest and Playwright](https://img.shields.io/badge/tested-Vitest%20%7C%20Playwright-d9a441?style=flat-square)

[Features](#features) · [Tech stack](#tech-stack) · [Getting started](#getting-started) · [Testing](#testing) · [Project structure](#project-structure) · [Documentation](#documentation)

</div>

---

## About

PUP Learning Portal gives each person a workspace that fits their role. **Students** follow their courses and deadlines. **Instructors** run their classes from activity to final grade. **Administrators** manage accounts, terms and enrollments across the university.

The portal uses the PUP grading scale (1.00 to 5.00) and weighted grade categories, and it keeps academic records intact. Deactivating an account, course or enrollment hides it without deleting its history.

## Highlights

- **Role-based workspaces** for students, instructors and administrators, enforced on the server
- **End-to-end coursework:** publish, submit, grade, return for revision and export
- **PUP grade computation** from weighted categories (Activities 40%, Quizzes 30%, Exams 30% by default)
- **Quizzes** that grade multiple-choice and true/false questions automatically and send short answers to the instructor
- **Notifications** in the app and by email for new activities, grades, announcements and returned work
- **Responsive design** in PUP maroon and gold, with light and dark themes

## Features

### For students

- Dashboard with upcoming deadlines, recent grades and announcements
- Course pages with activities and learning materials
- Text and file submissions (PDF, DOCX, ZIP or images, up to 20 MB)
- Quizzes, instructor feedback, and a grades view on the PUP scale
- Academic calendar, study planner, personal notes and class discussions

### For instructors

- Assignments and quizzes with deadlines, materials and submission types
- A review queue for grading, feedback and returning work for revision
- A gradebook with weighted categories, computed course grades and CSV export
- Attendance tracking and per-activity analytics (submission rate, average score)
- Course announcements and moderation tools for discussions

### For administrators

- Accounts, including approval of instructor access requests
- Courses, academic terms, instructor assignments and enrollments
- Bulk import of students and enrollments from CSV
- A read-only **Academic Progress** view of rosters, submissions and grades

### Across the platform

- Global search across courses, activities, materials and announcements
- Self-service password reset by email
- Account settings for profile, password and theme

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS 4, Lucide icons |
| API | Fastify 5, TypeScript, Node.js 22 |
| Data | PostgreSQL (Supabase), Supabase Storage for submission files |
| Email | Nodemailer over SMTP (e.g. Gmail) |
| Quality | pnpm workspaces, ESLint, Oxfmt, Vitest, React Testing Library, Playwright, GitHub Actions |

## Getting started

### Prerequisites

- **Node.js 22** and **pnpm 10.34.3**, both declared in `.mise.toml`
- **Corepack** on your PATH, because the repository scripts call `corepack pnpm`
- A **PostgreSQL** database. Supabase is the supported setup.

### 1. Install

```sh
git clone https://github.com/czrclhynn/PUPLearningManagementSystem.git
cd PUPLearningManagementSystem
corepack pnpm install --frozen-lockfile
```

### 2. Configure

Copy `.env.example` to `.env` at the repository root and fill in the database settings. Storage and email are optional. Every variable is listed under [Configuration](#configuration).

### 3. Set up the database

```sh
corepack pnpm db:migrate
```

Migrations run in a transaction and are safe to rerun. Then create the first administrator. Use a password of at least 12 characters. In PowerShell:

```powershell
$env:LMS_ADMIN_NAME = Read-Host "Administrator name"
$env:LMS_ADMIN_EMAIL = Read-Host "Administrator email"
$env:LMS_ADMIN_PASSWORD = Read-Host "Administrator password" -MaskInput
corepack pnpm db:bootstrap-admin
Remove-Item Env:LMS_ADMIN_PASSWORD
```

### 4. Run

Start the API and the frontend in two terminals:

```sh
corepack pnpm dev:api                  # API on http://127.0.0.1:3001
corepack pnpm dev --host 127.0.0.1     # App on http://127.0.0.1:8443
```

Open **http://127.0.0.1:8443** and sign in. Vite forwards API requests to the API server. To confirm the database connection, visit `http://127.0.0.1:3001/api/health/database`.

> **Blank page after updating packages?** If the browser console shows `504 (Outdated Optimize Dep)`, restart the frontend once with `corepack pnpm dev:fresh --host 127.0.0.1`.

## Configuration

Settings are read from the root `.env`. Shell variables take precedence over the file.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Default | Purpose |
| --- | --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD` | Port `5432` | PostgreSQL connection |
| `DB_SSLMODE` | `require` | Use `verify-full` together with `DB_SSLROOTCERT` to verify the server certificate |
| `DB_SSLROOTCERT` | Unset | Path to the PostgreSQL CA certificate |
| `API_HOST` / `API_PORT` | `127.0.0.1` / `3001` | API bind address and port |
| `API_TRUST_PROXY` | Unset | Trust `X-Forwarded-*` headers when the API runs behind a proxy |
| `PORT` | `8443` | Frontend dev and preview port |
| `APP_URL` | Unset | Public app URL used in email links |
| `SESSION_COOKIE_SECURE` | On in production | Set to `true` when the site is served over HTTPS |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Unset | Supabase Storage for file submissions (private `submissions` bucket) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Unset | Outgoing email for notifications and password resets |

For an IPv4-only network, use the [Supabase session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres#shared-pooler-session-mode).

</details>

## Available scripts

Run each script from the repository root with `corepack pnpm <script>`.

| Script | Description |
| --- | --- |
| `dev` / `dev:api` | Start the frontend or the API in watch mode |
| `db:migrate` | Apply pending database migrations |
| `db:bootstrap-admin` | Create the first administrator |
| `build` / `build:api` | Build the frontend into `dist/` or the API into `apps/api/dist/` |
| `preview` | Serve the frontend build locally |
| `lint` / `typecheck` / `format` | Run static checks or format the code |
| `test` / `test:e2e` | Run the unit and component tests, or the Playwright browser tests |
| `check` | Run the full quality gate: format, lint, types, tests and both builds |

## Testing

```sh
corepack pnpm check                          # the gate that CI runs
corepack pnpm exec playwright install chromium
corepack pnpm test:e2e                       # desktop and mobile browser tests
```

GitHub Actions runs `check` and the browser tests on every push and pull request.

<details>
<summary><strong>Live end-to-end tests</strong></summary>

The `e2e/*-live.spec.ts` suites drive the real API and database through every role. Start both servers, set `LMS_LIVE_DEMO=1` and provide `LMS_ADMIN_EMAIL` and `LMS_ADMIN_PASSWORD`, then run:

```sh
corepack pnpm test:e2e e2e/learning-live.spec.ts --project=desktop
```

These tests create sample records and deactivate them afterward. Run them only against a development database.

</details>

## Project structure

```text
src/
  app/              App shell: header, sidebar, navigation, search, notifications
  components/ui/    Shared UI components
  features/         One folder per feature (courses, gradebook, quizzes, admin, ...)
  styles/           Design tokens, themes and responsive layouts
apps/api/
  src/              Fastify server, auth, grading, storage and mail
  src/modules/      API routes, one module per domain
  migrations/       Numbered PostgreSQL migrations
e2e/                Playwright browser and live tests
docs/               QA guide and test plan
```

## Documentation

- [QA guide](docs/QA_GUIDE.md): a manual walkthrough of every role, API call and email
- [QA test plan](docs/QA_TEST_PLAN.md): the test plan and its coverage

## Team/Contributors

- Czercie Lhyanne Basco
- Khyle Cervantes
- Mark Jenel Cortas
- Jan Darwin Eugenio
- Troy Lauren Lazaro
- Geena Mae Nuesca

---

<div align="center">
<sub>Built for the Polytechnic University of the Philippines community.</sub>
</div>
