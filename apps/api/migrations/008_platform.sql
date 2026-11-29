CREATE TABLE IF NOT EXISTS lms.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('announcement', 'activity', 'grade', 'returned', 'discussion_reply', 'system')),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  body text CHECK (body IS NULL OR char_length(body) <= 1000),
  link text CHECK (link IS NULL OR (char_length(link) <= 500 AND link ~ '^/[A-Za-z0-9/_?=&.-]*$')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON lms.notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx
  ON lms.notifications (user_id) WHERE read_at IS NULL;

ALTER TABLE lms.notifications ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.password_resets (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  requested_ip text CHECK (requested_ip IS NULL OR char_length(requested_ip) <= 64)
);
CREATE INDEX IF NOT EXISTS password_resets_user_created_idx
  ON lms.password_resets (user_id, created_at DESC);

ALTER TABLE lms.password_resets ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  starts_on date NOT NULL,
  ends_on date NOT NULL CHECK (ends_on > starts_on),
  is_current boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS terms_name_unique_idx
  ON lms.terms (lower(btrim(name)));
CREATE UNIQUE INDEX IF NOT EXISTS terms_one_current_idx
  ON lms.terms (is_current) WHERE is_current;

ALTER TABLE lms.terms ENABLE ROW LEVEL SECURITY;

INSERT INTO lms.terms (name, starts_on, ends_on, is_current)
SELECT '2026-2027 First Semester', DATE '2026-08-10', DATE '2026-12-19', true
WHERE NOT EXISTS (SELECT 1 FROM lms.terms);

INSERT INTO lms.terms (name, starts_on, ends_on, is_current)
SELECT '2026-2027 Second Semester', DATE '2027-01-11', DATE '2027-05-29', false
WHERE NOT EXISTS (SELECT 1 FROM lms.terms WHERE lower(btrim(name)) = '2026-2027 second semester')
  AND EXISTS (SELECT 1 FROM lms.terms WHERE lower(btrim(name)) = '2026-2027 first semester');

ALTER TABLE lms.courses
  ADD COLUMN IF NOT EXISTS term_id uuid REFERENCES lms.terms (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS courses_term_idx
  ON lms.courses (term_id) WHERE term_id IS NOT NULL;

UPDATE lms.courses
SET term_id = (SELECT id FROM lms.terms WHERE is_current LIMIT 1)
WHERE term_id IS NULL
  AND EXISTS (SELECT 1 FROM lms.terms WHERE is_current);

CREATE TABLE IF NOT EXISTS lms.attendance (
  course_id uuid NOT NULL REFERENCES lms.courses (id) ON DELETE RESTRICT,
  student_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE RESTRICT,
  session_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('Present', 'Late', 'Absent', 'Excused')),
  remarks text CHECK (remarks IS NULL OR char_length(remarks) <= 500),
  recorded_by uuid NOT NULL REFERENCES lms.users (id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_id, student_id, session_date),
  FOREIGN KEY (student_id, course_id) REFERENCES lms.enrollments (student_id, course_id)
);
CREATE INDEX IF NOT EXISTS attendance_course_date_idx
  ON lms.attendance (course_id, session_date);
CREATE INDEX IF NOT EXISTS attendance_student_idx
  ON lms.attendance (student_id);
CREATE INDEX IF NOT EXISTS attendance_recorded_by_idx
  ON lms.attendance (recorded_by);

ALTER TABLE lms.attendance ENABLE ROW LEVEL SECURITY;

INSERT INTO lms.schema_migrations (version) VALUES ('008_platform');
