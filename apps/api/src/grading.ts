import type { PoolClient } from "pg";

export type GradeInput = {
  courseId: string;
  activityId: string;
  studentId: string;
  /** Must be an Instructor account (lms.grades FK). For auto-graded quizzes, the course instructor. */
  instructorId: string;
  /** null removes the grade. Already validated: 0 <= grade <= max_points, 2 decimals. */
  grade: string | number | null;
  feedback?: string | null;
  /** The user making the change (instructor, or the course instructor for auto-grading). */
  changedBy: string;
};

async function normalise(db: PoolClient, value: string | number): Promise<string> {
  const { rows } = await db.query<{ v: string }>("SELECT $1::numeric(10,2)::text AS v", [
    String(value),
  ]);
  return rows[0]!.v;
}

/**
 * Upserts or removes one grade and writes an lms.grade_history row in the caller's transaction.
 * The row is locked first so concurrent edits are serialised and history stays accurate.
 * Returns true when anything changed.
 */
export async function recordGrade(db: PoolClient, input: GradeInput): Promise<boolean> {
  const { courseId, activityId, studentId, instructorId, changedBy } = input;
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `grade:${activityId}:${studentId}`.toLowerCase(),
  ]);
  // Normalise to a 2-decimal numeric string so comparisons never go through floats.
  const grade = input.grade === null ? null : await normalise(db, input.grade);
  const feedback = input.feedback === undefined ? undefined : input.feedback?.trim() || null;
  const current = await db.query<{ id: string; grade: string; feedback: string | null }>(
    `SELECT id, grade::text AS grade, feedback FROM lms.grades
     WHERE student_id = $1 AND activity_id = $2 FOR UPDATE`,
    [studentId, activityId],
  );
  const before = current.rows[0];
  const oldGrade = before ? before.grade : null;
  const oldFeedback = before ? before.feedback : null;
  const newFeedback = feedback === undefined ? oldFeedback : feedback;

  let gradeId: string | null = before?.id ?? null;
  if (grade === null) {
    if (!before) return false;
    await db.query("DELETE FROM lms.grades WHERE id = $1", [before.id]);
  } else {
    if (before && before.grade === grade && oldFeedback === newFeedback) return false;
    const saved = await db.query<{ id: string }>(
      `INSERT INTO lms.grades (student_id, activity_id, course_id, instructor_id, grade, feedback, graded_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now(), now())
       ON CONFLICT (student_id, activity_id) DO UPDATE
         SET grade = EXCLUDED.grade, feedback = EXCLUDED.feedback,
             instructor_id = EXCLUDED.instructor_id, course_id = EXCLUDED.course_id,
             graded_at = now(), updated_at = now()
       RETURNING id`,
      [studentId, activityId, courseId, instructorId, grade, newFeedback],
    );
    gradeId = saved.rows[0]!.id;
  }
  await db.query(
    `INSERT INTO lms.grade_history
       (grade_id, course_id, activity_id, student_id, old_grade, new_grade, old_feedback, new_feedback, changed_by)
     VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7, $8, $9)`,
    [
      grade === null ? null : gradeId,
      courseId,
      activityId,
      studentId,
      oldGrade,
      grade,
      oldFeedback,
      grade === null ? null : newFeedback,
      changedBy,
    ],
  );
  return true;
}

/** Default gradebook categories, created once per course. Idempotent and safe under concurrency. */
export async function ensureCategories(db: PoolClient, courseId: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `categories:${courseId}`.toLowerCase(),
  ]);
  await db.query(
    `INSERT INTO lms.grade_categories (course_id, name, weight_percent, position)
     SELECT $1::uuid, d.name, d.weight_percent, d.position
     FROM (VALUES ('Activities', 40.00::numeric, 0), ('Quizzes', 30.00::numeric, 1), ('Exams', 30.00::numeric, 2))
       AS d (name, weight_percent, position)
     WHERE NOT EXISTS (SELECT 1 FROM lms.grade_categories gc WHERE gc.course_id = $1::uuid)
     ON CONFLICT DO NOTHING`,
    [courseId],
  );
}

export type CategoryPercent = {
  category_id: string;
  name: string;
  /** numeric as text, e.g. "40.00" */
  weight_percent: string;
  /** 2 decimals, or null when the student has no counted work in the category */
  percent: string | null;
};

export type StudentGrade = {
  student_id: string;
  categories: CategoryPercent[];
  /** 2 decimals, or null ("No grade yet") */
  course_percent: string | null;
  rounded_percent: number | null;
  /** e.g. "1.25" */
  grade_point: string | null;
  grade_label: string | null;
};

export type CourseGrades = { students: StudentGrade[]; warnings: string[] };

type GradeRow = {
  student_id: string;
  category_id: string;
  name: string;
  weight_percent: string;
  percent: string | null;
  course_percent: string | null;
  rounded_percent: number | null;
};

/**
 * Weighted course grades, computed entirely in Postgres numeric.
 * Counted work: Active activity with a category, Active enrollment, a grade row, and no
 * Returned submission. Category % = 100 * sum(grade) / sum(max_points); course % is the
 * weight-averaged category % over categories that have work and weight > 0.
 */
export async function computeCourseGrades(
  db: PoolClient,
  courseId: string,
  studentIds?: string[],
): Promise<CourseGrades> {
  const ids = studentIds ?? null;
  const { rows } = await db.query<GradeRow>(
    `WITH studs AS (
       SELECT e.student_id FROM lms.enrollments e
       WHERE e.course_id = $1 AND e.status = 'Active'
         AND ($2::uuid[] IS NULL OR e.student_id = ANY($2::uuid[]))
     ), cats AS (
       SELECT id, name, weight_percent, position FROM lms.grade_categories WHERE course_id = $1
     ), counted AS (
       SELECT g.student_id, a.category_id,
              100 * sum(g.grade) / sum(a.max_points) AS p
       FROM lms.grades g
       JOIN lms.activities a ON a.id = g.activity_id AND a.course_id = $1
       JOIN studs ON studs.student_id = g.student_id
       LEFT JOIN lms.submissions s ON s.activity_id = g.activity_id AND s.student_id = g.student_id
       WHERE g.course_id = $1 AND a.status = 'Active' AND a.category_id IS NOT NULL
         AND g.grade IS NOT NULL AND (s.id IS NULL OR s.status <> 'Returned'
              OR s.revision_due_at <= clock_timestamp())
         -- A resubmitted revision is not counted until it is regraded (grade older than it).
         AND NOT (s.id IS NOT NULL AND s.revision_count = 1 AND s.status = 'Submitted'
                  AND g.updated_at < s.submitted_at)
       GROUP BY g.student_id, a.category_id
     ), course AS (
       SELECT ct.student_id,
              sum(c.weight_percent * ct.p) / sum(c.weight_percent) AS c
       FROM counted ct
       JOIN cats c ON c.id = ct.category_id AND c.weight_percent > 0
       GROUP BY ct.student_id
     )
     SELECT st.student_id, c.id AS category_id, c.name, c.weight_percent::text AS weight_percent,
            round(ct.p, 2)::text AS percent,
            round(co.c, 2)::text AS course_percent,
            -- Round the displayed 2-decimal course % (74.496 shows 74.50 -> 75), not the raw value,
            -- so the PUP lookup always matches what the student sees.
            round(round(co.c, 2), 0)::int AS rounded_percent
     FROM studs st
     CROSS JOIN cats c
     LEFT JOIN counted ct ON ct.student_id = st.student_id AND ct.category_id = c.id
     LEFT JOIN course co ON co.student_id = st.student_id
     ORDER BY st.student_id, c.position, c.id`,
    [courseId, ids],
  );
  // Students are returned even when the course has no categories.
  const wanted = await db.query<{ student_id: string }>(
    `SELECT e.student_id FROM lms.enrollments e
     WHERE e.course_id = $1 AND e.status = 'Active'
       AND ($2::uuid[] IS NULL OR e.student_id = ANY($2::uuid[]))
     ORDER BY e.student_id`,
    [courseId, ids],
  );

  const rounded = [
    ...new Set(rows.map((r) => r.rounded_percent).filter((r): r is number => r !== null)),
  ];
  const scale = new Map<number, { grade_point: string; label: string | null }>();
  if (rounded.length) {
    const looked = await db.query<{ r: number; grade_point: string | null; label: string | null }>(
      `SELECT u.r, gs.grade_point::text AS grade_point, gs.label
       FROM unnest($1::int[]) AS u (r)
       LEFT JOIN LATERAL (
         SELECT grade_point, label FROM lms.grade_scale
         WHERE min_percent <= u.r ORDER BY min_percent DESC LIMIT 1
       ) gs ON true`,
      [rounded],
    );
    for (const row of looked.rows) {
      if (row.grade_point === null) throw new Error(`No grade scale row for ${row.r}%`);
      scale.set(row.r, { grade_point: row.grade_point, label: row.label });
    }
  }

  const byStudent = new Map<string, StudentGrade>();
  for (const { student_id } of wanted.rows) {
    byStudent.set(student_id, {
      student_id,
      categories: [],
      course_percent: null,
      rounded_percent: null,
      grade_point: null,
      grade_label: null,
    });
  }
  for (const row of rows) {
    const student = byStudent.get(row.student_id);
    if (!student) continue;
    student.categories.push({
      category_id: row.category_id,
      name: row.name,
      weight_percent: row.weight_percent,
      percent: row.percent,
    });
    if (row.course_percent !== null && row.rounded_percent !== null) {
      const pup = scale.get(row.rounded_percent)!;
      student.course_percent = row.course_percent;
      student.rounded_percent = row.rounded_percent;
      student.grade_point = pup.grade_point;
      student.grade_label = pup.label;
    }
  }

  const warnings: string[] = [];
  const meta = await db.query<{ total: string; uncategorised: number }>(
    `SELECT (SELECT coalesce(sum(weight_percent), 0) FROM lms.grade_categories WHERE course_id = $1)::text AS total,
            (SELECT count(*)::int FROM lms.activities
             WHERE course_id = $1 AND status = 'Active' AND category_id IS NULL) AS uncategorised`,
    [courseId],
  );
  const info = meta.rows[0]!;
  if (Number(info.total) !== 100)
    warnings.push(`Category weights add up to ${Number(info.total)}%, not 100%.`);
  if (info.uncategorised > 0)
    warnings.push(
      `${info.uncategorised} active ${info.uncategorised === 1 ? "activity has" : "activities have"} no category and ${info.uncategorised === 1 ? "is" : "are"} not counted.`,
    );
  return { students: [...byStudent.values()], warnings };
}
