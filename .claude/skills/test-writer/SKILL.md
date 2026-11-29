---
name: test-writer
description: How to write Vitest and Playwright tests for PUP LMS features. Preloaded by the test-writer agent.
user-invocable: false
---

# Writing tests

Read existing tests first: apps/api/src/app.test.ts, src/test/setup.ts, e2e/learning-live.spec.ts, e2e/student-flow.spec.ts.

## Per feature, cover
1. API happy path.
2. Role checks: other student 404, other instructor 404, student on staff route 403, unauthenticated 401.
3. Schema rejection: extra fields, missing fields, oversize values, bad uuid.
4. Deadline rule: submission after the due date is 422.
5. UI: renders real data, empty state, error state, Toast on save.
6. Reload persistence (Playwright): add an item, reload, still there.
7. Grading features: boundary values of the 1.00 to 5.00 scale and weight sums of 100%.

## Rules
- Playwright specs create their own records with unique names and deactivate them in `finally`.
- Never hard-code real credentials or read .env.
- Do not weaken or delete an existing test to make it pass. If a test fails because of a real bug, report it.
- Write only *.test.ts(x), src/test and e2e files.
- Run `corepack pnpm test`. Do NOT run e2e (it uses the live Supabase database); tell the caller the exact command to run.
