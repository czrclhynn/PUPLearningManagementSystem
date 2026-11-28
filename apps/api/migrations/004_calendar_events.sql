CREATE TABLE IF NOT EXISTS lms.calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES lms.users (id) ON DELETE CASCADE,
  course_id uuid REFERENCES lms.courses (id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 2000),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  kind text NOT NULL DEFAULT 'study' CHECK (kind IN ('study', 'reminder', 'personal')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS calendar_events_owner_starts_idx
  ON lms.calendar_events (owner_id, starts_at);
CREATE INDEX IF NOT EXISTS calendar_events_course_idx
  ON lms.calendar_events (course_id) WHERE course_id IS NOT NULL;

ALTER TABLE lms.calendar_events ENABLE ROW LEVEL SECURITY;

INSERT INTO lms.schema_migrations (version) VALUES ('004_calendar_events');
