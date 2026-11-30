# Testing

[Back to index](README.md)

The quality check `corepack pnpm check` runs formatting, lint, type checks, unit tests and both builds.

**Our test run (2026-11-30, Asia/Manila, on commit `0676439`):** we installed the packages, ran `corepack pnpm check` (passed: 21 test files, 836 tests, both builds, 1 lint warning), ran the migrations on a local PostgreSQL 17 database, created an administrator, started the API and the frontend, and signed in through the API. We also ran the live browser tests against that local setup: 6 passed, 1 skipped, and 1 failed only because the test expects a Supabase SSL connection and the local database had none. We did not test Supabase Storage file uploads or SMTP email with real credentials.

The test tools are listed under Tech Stack in [Architecture](architecture.md). Test limits, such as the live browser tests not running in CI, are listed in [Known Issues](known-issues.md).

[Back to index](README.md)
