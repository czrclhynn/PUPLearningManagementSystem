CREATE TABLE IF NOT EXISTS lms.notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE CASCADE,
  course_id uuid REFERENCES lms.courses (id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 50000),
  bookmarked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notes_owner_updated_idx
  ON lms.notes (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS notes_course_idx
  ON lms.notes (course_id) WHERE course_id IS NOT NULL;

ALTER TABLE lms.notes ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.planner_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE CASCADE,
  course_id uuid REFERENCES lms.courses (id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  due_date date,
  done boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planner_tasks_owner_done_position_idx
  ON lms.planner_tasks (owner_id, done, position);
CREATE INDEX IF NOT EXISTS planner_tasks_course_idx
  ON lms.planner_tasks (course_id) WHERE course_id IS NOT NULL;

ALTER TABLE lms.planner_tasks ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.discussion_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses (id) ON DELETE RESTRICT,
  author_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 10000),
  pinned boolean NOT NULL DEFAULT false,
  locked boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS discussion_threads_course_feed_idx
  ON lms.discussion_threads (course_id, pinned DESC, last_activity_at DESC) WHERE status = 'Active';
CREATE INDEX IF NOT EXISTS discussion_threads_author_idx
  ON lms.discussion_threads (author_id);

ALTER TABLE lms.discussion_threads ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lms.discussion_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES lms.discussion_threads (id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE RESTRICT,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 5000),
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS discussion_replies_thread_created_idx
  ON lms.discussion_replies (thread_id, created_at);
CREATE INDEX IF NOT EXISTS discussion_replies_author_idx
  ON lms.discussion_replies (author_id);

ALTER TABLE lms.discussion_replies ENABLE ROW LEVEL SECURITY;

INSERT INTO lms.schema_migrations (version) VALUES ('006_notes_planner_discussions');
