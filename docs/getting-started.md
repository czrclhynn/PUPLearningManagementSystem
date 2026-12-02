# Getting Started

[Back to index](README.md)

Requirements: Node.js 22, Corepack (comes with Node.js), pnpm 10.34.3 (Corepack downloads it), and a PostgreSQL database (Supabase is the supported setup).

1. Clone the repository:
   `git clone https://github.com/czrclhynn/PUPLearningManagementSystem.git` and open the folder.
2. Install the packages with `corepack pnpm install --frozen-lockfile`.
3. Copy `.env.example` to `.env` in the project root and fill in the values. Required: `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`, `DB_SSLMODE` (use `require` for Supabase). Optional: `DB_SSLROOTCERT`, `API_HOST`, `API_PORT` (default 3001), `PORT` (frontend, default 8443), `APP_URL` (public https address used in reset emails), `SESSION_COOKIE_SECURE`, `API_TRUST_PROXY`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (needed for file submissions), and `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` (needed for password reset email). Never commit the `.env` file.
4. Create or update the database tables with `corepack pnpm db:migrate`. The command applies pending migrations and can be run again safely.
5. Create the first administrator. Set `LMS_ADMIN_NAME`, `LMS_ADMIN_EMAIL` and `LMS_ADMIN_PASSWORD` (12 or more characters) in the terminal, then run `corepack pnpm db:bootstrap-admin`.
6. Start the API in one terminal: `corepack pnpm dev:api` (listens on http://127.0.0.1:3001).
7. Start the frontend in a second terminal: `corepack pnpm dev --host 127.0.0.1` (opens on http://127.0.0.1:8443).
8. Open http://127.0.0.1:8443 and sign in with the administrator account. To check the database connection, open http://127.0.0.1:3001/api/health/database.
9. Optional quality check: `corepack pnpm check` runs formatting, lint, type checks, unit tests and both builds.

There is no sample data seeder. After step 5, the administrator creates terms, instructors (or approves instructor requests), courses, students and enrollments from the dashboard or by CSV import.

For the results of our own setup and test run, see [Testing](testing.md). For setup limits such as missing storage or SMTP settings, see [Known Issues](known-issues.md).

[Back to index](README.md)
