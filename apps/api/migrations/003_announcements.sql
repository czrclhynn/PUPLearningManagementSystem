CREATE TABLE IF NOT EXISTS lms.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid REFERENCES lms.courses (id) ON DELETE RESTRICT,
  author_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 10000),
  pinned boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS announcements_course_created_idx
  ON lms.announcements (course_id, created_at DESC) WHERE status = 'Active';
CREATE INDEX IF NOT EXISTS announcements_author_idx ON lms.announcements (author_id);

CREATE TABLE IF NOT EXISTS lms.announcement_reads (
  announcement_id uuid NOT NULL REFERENCES lms.announcements (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX IF NOT EXISTS announcement_reads_user_idx ON lms.announcement_reads (user_id);

ALTER TABLE lms.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.announcement_reads ENABLE ROW LEVEL SECURITY;

INSERT INTO lms.schema_migrations (version) VALUES ('003_announcements');
