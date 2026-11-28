ALTER TABLE lms.activities
  ADD COLUMN IF NOT EXISTS submission_type text NOT NULL DEFAULT 'text'
  CHECK (submission_type IN ('text', 'file', 'both'));

ALTER TABLE lms.submissions
  ADD COLUMN IF NOT EXISTS file_name text CHECK (file_name IS NULL OR char_length(file_name) BETWEEN 1 AND 255),
  ADD COLUMN IF NOT EXISTS file_size integer CHECK (file_size IS NULL OR (file_size > 0 AND file_size <= 20971520)),
  ADD COLUMN IF NOT EXISTS file_type text CHECK (file_type IS NULL OR char_length(file_type) <= 100);

-- File metadata is all-or-nothing and tied to file_reference.
-- NOT VALID: legacy rows are not re-checked; every new or updated row is enforced.
ALTER TABLE lms.submissions DROP CONSTRAINT IF EXISTS submissions_file_metadata_consistent;
ALTER TABLE lms.submissions
  ADD CONSTRAINT submissions_file_metadata_consistent CHECK (
    (file_reference IS NULL AND file_name IS NULL AND file_size IS NULL AND file_type IS NULL)
    OR
    (file_reference IS NOT NULL AND file_name IS NOT NULL AND file_size IS NOT NULL AND file_type IS NOT NULL)
  ) NOT VALID;

-- file_reference is the object path in the private 'submissions' bucket:
-- courseId/activityId/studentId/uuid-safeName
ALTER TABLE lms.submissions DROP CONSTRAINT IF EXISTS submissions_file_reference_format;
ALTER TABLE lms.submissions
  ADD CONSTRAINT submissions_file_reference_format CHECK (
    file_reference IS NULL
    OR file_reference ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}-[A-Za-z0-9._-]{1,120}$'
  ) NOT VALID;

-- Defence in depth against javascript:/data: links in learning material.
-- NOT VALID so pre-existing rows do not block this migration; new and updated rows must be https.
ALTER TABLE lms.activities DROP CONSTRAINT IF EXISTS activities_material_url_https;
ALTER TABLE lms.activities
  ADD CONSTRAINT activities_material_url_https CHECK (
    material_url IS NULL OR material_url ~ '^https://'
  ) NOT VALID;

INSERT INTO lms.schema_migrations (version) VALUES ('005_file_submissions');
