---
name: api-module-builder
description: Conventions for adding Fastify routes to the PUP LMS API. Preloaded by the api-module-builder agent.
user-invocable: false
---

# Adding or changing an API route

1. Read an existing module first (apps/api/src/modules/learning.ts and admin.ts) and copy its patterns.
2. New module goes in `apps/api/src/modules/<name>.ts` and is registered in `apps/api/src/app.ts`.
3. Resolve the user with `currentUser`, check the role in an `onRequest` hook, and use `reject` for failures.
4. Validate every body, params and querystring with JSON schema using `additionalProperties: false`. Use the shared `uuid` pattern for ids.
5. Writes use `transaction()` from database.ts. Parameterised SQL only, never string-built SQL.
6. Scope data by role in the query itself:
   - Student: only courses with an Active enrollment.
   - Instructor: only courses where instructor_id is the caller.
   - Admin: global, and read-only for learning content.
7. Writes require the `X-LMS-Request: 1` header, as the existing routes do.
8. Return 404 (not 403) when a record exists but belongs to someone else, as the existing routes do.
9. Deactivate instead of delete. Late submissions stay blocked (422 after the due date).
10. Never log or return password hashes, tokens or service keys.

# Verify
Run `corepack pnpm typecheck`, `lint` and `test`. Tell the caller to run the role-security-reviewer and test-writer agents next.

# Do not
Touch SQL migrations, the frontend, package.json or .env.
