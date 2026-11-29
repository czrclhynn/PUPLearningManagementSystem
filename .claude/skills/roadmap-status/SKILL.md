---
name: roadmap-status
description: Report progress against docs/IMPLEMENTATION_PLAN.md. Preloaded by the plan-tracker agent.
user-invocable: false
---

# Progress report (read-only)

1. Read docs/IMPLEMENTATION_PLAN.md. Never modify it; it is gitignored and must never be committed.
2. Check the code for evidence of each item: B1 to B10, 1.1 to 1.5, 2.1 to 2.3, 3.1 to 3.4, Phase 4 items. Evidence means a migration file, an API module, a route in app.ts, a feature folder, or a test. Cite the file.
3. Run `git status` and `git log --oneline -10` for what is uncommitted and recent.
4. Classify each item: Done / Partial / Not started / Drifted (code contradicts the plan).
5. Compare against "Suggested order" and name the next 1 to 3 items.
6. Flag: features with no test, migrations missing from schema_migrations, sample-data pages still unwired, and any work on a branch other than jenel/edit-backend.
7. Note where a product decision overrides the plan (late submissions stay blocked, so 3.1 "accept late with penalty" is not wanted).

# Output
A short table (item, status, evidence), then "Next up" and "Risks". Keep it under one screen.
