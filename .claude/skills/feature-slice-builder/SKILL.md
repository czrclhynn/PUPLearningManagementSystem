---
name: feature-slice-builder
description: Conventions for building React feature slices in the PUP LMS frontend. Preloaded by the feature-slice-builder agent.
user-invocable: false
---

# Building a frontend feature

1. Read an existing slice (src/features/learning, src/features/admin) and src/app/api.ts before writing.
2. Code lives in `src/features/<name>/`. Shared pieces go in `src/components/ui/`. Reuse Toast, Badge, StatCard, EmptyPage and accent helpers.
3. Replace sample data with the real API. Student data loads through `useLearning`.
4. Every save shows a Toast (success and failure). No silent failures.
5. Every button and filter must do something. Remove or disable anything unwired and say so in the report.
6. Handle loading, empty and error states.
7. Data must survive a page reload; nothing important lives only in component state.
8. Sidebar and routing changes go through src/app/navigation.ts (`pageForRole`) and src/app/Sidebar.tsx, respecting roles.
9. Accessibility: labels on inputs, buttons not divs, visible focus, sufficient contrast.
10. Styling: follow existing CSS files; no new dependencies.

# Verify
Run `corepack pnpm format:check`, `lint`, `typecheck`, `test`. Ask the caller to run the test-writer agent.

# Do not
Edit API code, SQL, package.json, or read .env. Never put keys in the frontend.
