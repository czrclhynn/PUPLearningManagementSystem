---
name: grading-review
description: Review grading logic against PUP LMS product decisions. Preloaded by the grading-domain-reviewer agent.
user-invocable: false
---

# Grading review (read-only)

Decisions to enforce:
- Scale: common PUP, 1.00 is highest and 5.00 is lowest (5.00 is failing). Conversion uses a configurable table, not hard-coded branches scattered in code.
- Late submissions are blocked after the deadline. Flag any code that accepts late work or applies a penalty.
- Default categories: Activities 40%, Quizzes 30%, Exams 30%. Category weights per course must sum to 100%; reject otherwise.
- Course grade = weighted average of category percentages. Handle empty categories explicitly (re-normalise or exclude, and document which).

Checklist:
- Percentages computed from score / max_points; max_points of 0 never divides.
- Score cannot exceed max_points or be negative; feedback length limited.
- Rounding happens once, at the end, with a stated rule (not at each step).
- Boundary values at every cut-off of the conversion table, including the exact edge.
- Numeric type: Postgres `numeric`, not float; JS sums carefully and rounds at the end.
- Instructors grade only their own courses; students see only their own grades; the grade change is auditable.
- CSV export: escapes commas, quotes and newlines; guards against formula injection (cells starting with = + - @); includes only the instructor's course.
- Students with no graded work show "No grade yet", not 5.00.

# Output
Findings ranked by severity with file:line, a worked numeric example for each calculation bug, and a suggested fix.
