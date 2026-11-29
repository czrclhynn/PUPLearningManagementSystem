-- Phase 3: return for revision (3.2), quizzes (3.3), weighted gradebook (3.4).
-- 3.1 (late submissions) is intentionally skipped: late submissions stay blocked.

-- 3.2 Return for revision -----------------------------------------------------
-- Returning requires a revision due date; one resubmission is allowed until then.
ALTER TABLE lms.submissions
  ADD COLUMN IF NOT EXISTS returned_at timestamptz,
  ADD COLUMN IF NOT EXISTS return_comment text CHECK (return_comment IS NULL OR char_length(return_comment) <= 2000),
  ADD COLUMN IF NOT EXISTS returned_by uuid REFERENCES lms.users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revision_count integer NOT NULL DEFAULT 0 CHECK (revision_count BETWEEN 0 AND 1),
  ADD COLUMN IF NOT EXISTS revision_due_at timestamptz;

-- NOT VALID: pre-existing Returned rows (if any) have no returned_at.
ALTER TABLE lms.submissions DROP CONSTRAINT IF EXISTS submissions_returned_requires_due;
ALTER TABLE lms.submissions
  ADD CONSTRAINT submissions_returned_requires_due CHECK (
    status <> 'Returned' OR (returned_at IS NOT NULL AND revision_due_at IS NOT NULL)
  ) NOT VALID;

CREATE TABLE IF NOT EXISTS lms.submission_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES lms.submissions (id) ON DELETE CASCADE,
  version_no integer NOT NULL CHECK (version_no >= 1),
  submission_content text,
  file_reference text,
  file_name text,
  file_size integer,
  file_type text,
  submitted_at timestamptz NOT NULL,
  return_comment text CHECK (return_comment IS NULL OR char_length(return_comment) <= 2000),
  returned_at timestamptz,
  returned_by uuid REFERENCES lms.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (submission_id, version_no)
);
CREATE INDEX IF NOT EXISTS submission_versions_returned_by_idx
  ON lms.submission_versions (returned_by) WHERE returned_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS submissions_returned_by_idx
  ON lms.submissions (returned_by) WHERE returned_by IS NOT NULL;

ALTER TABLE lms.submission_versions ENABLE ROW LEVEL SECURITY;

-- 3.4 Gradebook categories (created before activities.category_id) -----------
-- Name uniqueness is case-insensitive via the index below (no UNIQUE (course_id, name)).
CREATE TABLE IF NOT EXISTS lms.grade_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  weight_percent numeric(5, 2) NOT NULL CHECK (weight_percent BETWEEN 0 AND 100),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, course_id)
);
ALTER TABLE lms.grade_categories DROP CONSTRAINT IF EXISTS grade_categories_course_id_name_key;
ALTER TABLE lms.grade_categories DROP CONSTRAINT IF EXISTS grade_categories_id_course_id_key;
ALTER TABLE lms.grade_categories ADD CONSTRAINT grade_categories_id_course_id_key UNIQUE (id, course_id);
CREATE UNIQUE INDEX IF NOT EXISTS grade_categories_course_name_ci_idx
  ON lms.grade_categories (course_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS grade_categories_course_position_idx
  ON lms.grade_categories (course_id, position);

ALTER TABLE lms.grade_categories ENABLE ROW LEVEL SECURITY;

-- 3.3 / 3.4 activity columns ---------------------------------------------------
ALTER TABLE lms.activities
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'assignment' CHECK (kind IN ('assignment', 'quiz')),
  ADD COLUMN IF NOT EXISTS time_limit_minutes integer CHECK (time_limit_minutes IS NULL OR time_limit_minutes BETWEEN 1 AND 600),
  ADD COLUMN IF NOT EXISTS attempts_allowed integer NOT NULL DEFAULT 1 CHECK (attempts_allowed BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS category_id uuid;

-- Only quizzes may have a time limit or multiple attempts.
ALTER TABLE lms.activities DROP CONSTRAINT IF EXISTS activities_quiz_settings_check;
ALTER TABLE lms.activities
  ADD CONSTRAINT activities_quiz_settings_check CHECK (
    kind = 'quiz' OR (time_limit_minutes IS NULL AND attempts_allowed = 1)
  );

-- Category must belong to the same course as the activity.
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'lms.activities'::regclass
      AND c.contype = 'f'
      AND c.confrelid = 'lms.grade_categories'::regclass
  LOOP
    EXECUTE format('ALTER TABLE lms.activities DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;
ALTER TABLE lms.activities
  ADD CONSTRAINT activities_category_course_fkey
  FOREIGN KEY (category_id, course_id) REFERENCES lms.grade_categories (id, course_id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS activities_category_idx
  ON lms.activities (category_id) WHERE category_id IS NOT NULL;

-- Backfill default categories (Activities 40, Quizzes 30, Exams 30) per course.
INSERT INTO lms.grade_categories (course_id, name, weight_percent, position)
SELECT c.id, d.name, d.weight_percent, d.position
FROM lms.courses c
CROSS JOIN (VALUES ('Activities', 40.00::numeric, 0), ('Quizzes', 30.00::numeric, 1), ('Exams', 30.00::numeric, 2))
  AS d (name, weight_percent, position)
WHERE NOT EXISTS (
  SELECT 1 FROM lms.grade_categories gc
  WHERE gc.course_id = c.id AND lower(btrim(gc.name)) = lower(btrim(d.name))
);

UPDATE lms.activities a
SET category_id = gc.id
FROM lms.grade_categories gc
WHERE gc.course_id = a.course_id AND gc.name = 'Activities' AND a.category_id IS NULL;

-- 3.3 Quizzes -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.quiz_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL REFERENCES lms.activities (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('multiple_choice', 'true_false', 'short_answer')),
  prompt text NOT NULL CHECK (char_length(btrim(prompt)) BETWEEN 1 AND 2000),
  choices jsonb CHECK (choices IS NULL OR jsonb_typeof(choices) = 'array'),
  answer jsonb,
  points numeric(7, 2) NOT NULL CHECK (points > 0),
  position integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quiz_questions_shape_check CHECK (
    (kind = 'multiple_choice'
      AND jsonb_typeof(choices) = 'array'
      AND jsonb_array_length(choices) BETWEEN 2 AND 10
      AND jsonb_typeof(answer) = 'number')
    OR (kind = 'true_false' AND jsonb_typeof(answer) = 'boolean')
    OR (kind = 'short_answer' AND (answer IS NULL OR jsonb_typeof(answer) = 'array'))
  )
);
CREATE INDEX IF NOT EXISTS quiz_questions_activity_position_idx
  ON lms.quiz_questions (activity_id, position);

ALTER TABLE lms.quiz_questions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL,
  course_id uuid NOT NULL,
  student_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  started_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  auto_score numeric(7, 2) CHECK (auto_score IS NULL OR auto_score >= 0),
  needs_review boolean NOT NULL DEFAULT false,
  FOREIGN KEY (activity_id, course_id) REFERENCES lms.activities (id, course_id),
  FOREIGN KEY (student_id, course_id) REFERENCES lms.enrollments (student_id, course_id),
  UNIQUE (activity_id, student_id, attempt_no)
);
CREATE INDEX IF NOT EXISTS quiz_attempts_student_course_idx
  ON lms.quiz_attempts (student_id, course_id);
CREATE INDEX IF NOT EXISTS quiz_attempts_activity_course_idx
  ON lms.quiz_attempts (activity_id, course_id);
-- At most one open (unsubmitted) attempt per student per quiz.
CREATE UNIQUE INDEX IF NOT EXISTS quiz_attempts_one_open_idx
  ON lms.quiz_attempts (activity_id, student_id) WHERE submitted_at IS NULL;

ALTER TABLE lms.quiz_attempts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.quiz_answers (
  attempt_id uuid NOT NULL REFERENCES lms.quiz_attempts (id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES lms.quiz_questions (id),
  answer jsonb NOT NULL,
  -- Snapshot of the question's points at answer time.
  max_points numeric(7, 2) NOT NULL CHECK (max_points > 0),
  points_awarded numeric(7, 2) CHECK (points_awarded IS NULL OR points_awarded >= 0),
  PRIMARY KEY (attempt_id, question_id),
  CHECK (points_awarded IS NULL OR points_awarded <= max_points)
);
CREATE INDEX IF NOT EXISTS quiz_answers_question_idx
  ON lms.quiz_answers (question_id);

ALTER TABLE lms.quiz_answers ENABLE ROW LEVEL SECURITY;

-- Quizzes -> grades: a quiz submission row links to the attempt that produced it.
ALTER TABLE lms.submissions
  ADD COLUMN IF NOT EXISTS quiz_attempt_id uuid REFERENCES lms.quiz_attempts (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS submissions_quiz_attempt_idx
  ON lms.submissions (quiz_attempt_id) WHERE quiz_attempt_id IS NOT NULL;

-- Replace the 001 content CHECK (found by definition, name not hardcoded).
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'lms.submissions'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%submission_content%'
      AND pg_get_constraintdef(c.oid) LIKE '%file_reference%'
      AND pg_get_constraintdef(c.oid) NOT LIKE '%file_name%'
      AND pg_get_constraintdef(c.oid) NOT LIKE '%quiz_attempt_id%'
  LOOP
    EXECUTE format('ALTER TABLE lms.submissions DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;
ALTER TABLE lms.submissions DROP CONSTRAINT IF EXISTS submissions_content_or_quiz_check;
ALTER TABLE lms.submissions
  ADD CONSTRAINT submissions_content_or_quiz_check CHECK (
    coalesce(nullif(btrim(submission_content), ''), nullif(btrim(file_reference), '')) IS NOT NULL
    OR quiz_attempt_id IS NOT NULL
  );

-- 3.4 Grades without submissions ------------------------------------------------
ALTER TABLE lms.grades
  ADD COLUMN IF NOT EXISTS course_id uuid,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE lms.grades g
SET course_id = a.course_id
FROM lms.activities a
WHERE a.id = g.activity_id AND g.course_id IS NULL;

ALTER TABLE lms.grades ALTER COLUMN course_id SET NOT NULL;

-- Drop the 001 FK grades(activity_id, student_id) -> submissions (found by catalog).
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'lms.grades'::regclass
      AND c.contype = 'f'
      AND c.confrelid = 'lms.submissions'::regclass
  LOOP
    EXECUTE format('ALTER TABLE lms.grades DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE lms.grades DROP CONSTRAINT IF EXISTS grades_activity_course_fkey;
ALTER TABLE lms.grades
  ADD CONSTRAINT grades_activity_course_fkey
  FOREIGN KEY (activity_id, course_id) REFERENCES lms.activities (id, course_id);
ALTER TABLE lms.grades DROP CONSTRAINT IF EXISTS grades_enrollment_fkey;
ALTER TABLE lms.grades
  ADD CONSTRAINT grades_enrollment_fkey
  FOREIGN KEY (student_id, course_id) REFERENCES lms.enrollments (student_id, course_id);
ALTER TABLE lms.grades DROP CONSTRAINT IF EXISTS grades_feedback_length_check;
ALTER TABLE lms.grades
  ADD CONSTRAINT grades_feedback_length_check CHECK (feedback IS NULL OR char_length(feedback) <= 5000);
CREATE INDEX IF NOT EXISTS grades_course_idx ON lms.grades (course_id);

-- Grade audit trail (written by the API in the same transaction; no trigger).
CREATE TABLE IF NOT EXISTS lms.grade_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grade_id uuid REFERENCES lms.grades (id) ON DELETE SET NULL,
  course_id uuid NOT NULL,
  activity_id uuid NOT NULL,
  student_id uuid NOT NULL,
  old_grade numeric(7, 2),
  new_grade numeric(7, 2),
  old_feedback text,
  new_feedback text,
  changed_by uuid NOT NULL REFERENCES lms.users (id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS grade_history_lookup_idx
  ON lms.grade_history (course_id, student_id, activity_id, changed_at);
CREATE INDEX IF NOT EXISTS grade_history_grade_idx
  ON lms.grade_history (grade_id) WHERE grade_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS grade_history_changed_by_idx
  ON lms.grade_history (changed_by);

ALTER TABLE lms.grade_history ENABLE ROW LEVEL SECURITY;

-- 3.4 PUP grade scale (lookup: row with greatest min_percent <= score) --------
-- Whole-number boundaries; the API rounds to a whole percent before lookup.
CREATE TABLE IF NOT EXISTS lms.grade_scale (
  min_percent numeric(5, 2) PRIMARY KEY CHECK (min_percent BETWEEN 0 AND 100 AND min_percent = trunc(min_percent)),
  grade_point numeric(3, 2) NOT NULL CHECK (grade_point IN (1.00, 1.25, 1.50, 1.75, 2.00, 2.25, 2.50, 2.75, 3.00, 5.00)),
  label text
);

ALTER TABLE lms.grade_scale ENABLE ROW LEVEL SECURITY;

INSERT INTO lms.grade_scale (min_percent, grade_point, label) VALUES
  (97, 1.00, 'Excellent'),
  (94, 1.25, 'Excellent'),
  (91, 1.50, 'Very Good'),
  (88, 1.75, 'Very Good'),
  (85, 2.00, 'Good'),
  (82, 2.25, 'Good'),
  (79, 2.50, 'Satisfactory'),
  (76, 2.75, 'Satisfactory'),
  (75, 3.00, 'Passing'),
  (0, 5.00, 'Failed')
ON CONFLICT DO NOTHING;

INSERT INTO lms.schema_migrations (version) VALUES ('007_grading_assessment');
