# Known Issues and Limitations

[Back to index](README.md)

Intentional limits (from the code and the QA guide in `docs/`):

- Students cannot register themselves. Only administrators create student accounts (one by one or by CSV).
- Late submissions are blocked. There is no late-penalty mode.
- One submission per activity, and only one resubmission after the instructor returns it.
- For quizzes with several attempts, the highest attempt counts.
- In the course grade, ungraded and returned items are left out (not counted as zero), and empty categories are skipped and the remaining weights rebalanced.
- Administrators can read discussions and attendance but cannot write to them.
- A rejected instructor cannot be re-approved; the person must register again with another email.
- Pending, rejected and deactivated accounts get the same sign-in error as a wrong password (by design, so the system does not reveal which emails exist).

Gaps and issues found while reading the code:

- **Email:** only the password reset sends email. The README says notifications are also sent by email for new activities, grades, announcements and returned work, but the code sends those as in-app notifications only.
- **File submissions** need `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Without them, the API answers "Storage is not configured."
- **Password reset email** needs the SMTP settings. Without them, emails are skipped. The API also warns at startup if `APP_URL` is not an https address, and reset links fall back to `http://localhost:8443`.
- **No seed or demo data:** every term, course, user and enrollment has to be created after setup.
- **No deployment configuration:** the repository has no hosting setup. **TODO:** confirm where the demo will run.
- **Leftovers from Figma Make:** the root package is still named `figma-make-app`, the `.figma/` folder remains, and `@supabase/supabase-js` and `@supabase/ssr` are listed as frontend dependencies but are not used in the code.
- **Two lock files:** both `pnpm-lock.yaml` and `package-lock.json` exist, even though the project uses pnpm.
- **Lint:** one warning in `src/components/ui/Toast.tsx` (fast refresh rule). It does not break the build.
- **Live browser tests** in `e2e/*-live.spec.ts` need a running API and database, so they do not run in CI. CI runs the unit tests, both builds and the non-live browser tests. The last CI run on `main` passed (commit `0676439`, 2026-11-30 05:50 Asia/Manila).
- **TODO:** any other issues the group knows about from their own testing.

[Back to index](README.md)
