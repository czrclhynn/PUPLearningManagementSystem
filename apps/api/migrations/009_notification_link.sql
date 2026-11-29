-- Tighten the notification link check so protocol-relative URLs ("//host") are rejected.
-- Links are written only by the API as in-app paths, so existing rows already comply.
DO $$
DECLARE existing text;
BEGIN
  FOR existing IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'lms.notifications'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%link%'
  LOOP
    EXECUTE format('ALTER TABLE lms.notifications DROP CONSTRAINT %I', existing);
  END LOOP;
END
$$;

ALTER TABLE lms.notifications ADD CONSTRAINT notifications_link_check
  CHECK (link IS NULL OR (char_length(link) <= 500 AND link ~ '^/(?!/)[A-Za-z0-9/_?=&.-]*$'));

INSERT INTO lms.schema_migrations (version) VALUES ('009_notification_link');
