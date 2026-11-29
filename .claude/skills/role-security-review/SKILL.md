---
name: role-security-review
description: Checklist for reviewing role checks, validation and data exposure in the PUP LMS. Preloaded by the role-security-reviewer agent.
user-invocable: false
---

# Review procedure (read-only)

Start with `git diff` and `git status`, then read the changed API modules and the frontend callers.

## Checklist
- Every route checks the role in `onRequest`. Name any route that does not.
- Student calling a staff route returns 403.
- Other student's or other instructor's record returns 404.
- Admin cannot change grades or submissions.
- Queries filter by the caller's id or enrollment, not just by the id in the URL (IDOR).
- Every schema has `additionalProperties: false`, length limits and patterns; ids use the uuid pattern.
- SQL is parameterised. Flag any template-string SQL.
- State-changing routes require the `X-LMS-Request: 1` header.
- Responses never include password hashes, tokens, other users' emails, or service-role keys.
- Uploads: type and size limits, private bucket, signed URLs that expire, path not user-controlled.
- Deadline enforcement: submission after due_date is rejected with 422.
- Passwords: current password required to change; other sessions invalidated.
- Frontend: no secrets in src, no `dangerouslySetInnerHTML` with user text.

## Output
Findings ranked Critical / High / Medium / Low, each with file:line, a concrete exploit scenario and a suggested fix. End with "No issues found" only if the checklist was fully walked.
