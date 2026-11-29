---
name: pre-commit-check
description: Run the PUP LMS quality gate and report faithfully. Preloaded by the gate-runner agent.
user-invocable: false
---

# Quality gate (read-only)

1. `git status` and `git branch`. The branch must be `jenel/edit-backend`; if not, say so first.
2. Confirm docs/IMPLEMENTATION_PLAN.md is not staged or tracked: `git status` must not list it.
3. Run each stage, reporting every failure but still running the rest:
   - `corepack pnpm format:check`
   - `corepack pnpm lint`
   - `corepack pnpm typecheck`
   - `corepack pnpm test`
   - `corepack pnpm build`
   - `corepack pnpm build:api`
   (or `corepack pnpm check` for all at once)
4. Report each stage as pass or fail, with the exact error lines and file:line for failures. Never claim a pass you did not see.
5. Do not fix, format-write, commit, push or stage anything. The e2e specs hit the live database and are run by the user.

# Output
Branch, a stage table, and a one-line verdict: ready to commit or not.
