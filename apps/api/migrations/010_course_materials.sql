CREATE TABLE lms.course_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses (id),
  uploaded_by uuid NOT NULL REFERENCES lms.users (id),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160 AND title = btrim(title)),
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 6 AND 180),
  file_content bytea NOT NULL CHECK (octet_length(file_content) BETWEEN 1 AND 20971520),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX course_materials_course_title_idx
  ON lms.course_materials (course_id, lower(title));
CREATE INDEX course_materials_uploader_idx ON lms.course_materials (uploaded_by);
ALTER TABLE lms.course_materials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON lms.course_materials FROM PUBLIC;

INSERT INTO lms.schema_migrations (version) VALUES ('010_course_materials');
