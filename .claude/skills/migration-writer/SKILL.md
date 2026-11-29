---
name: migration-writer
description: Rules for writing a new PUP LMS Postgres migration. Preloaded by the migration-writer agent.
user-invocable: false
---

# Writing a migration

1. List apps/api/migrations/ and pick the next number (currently 003). Never edit 001 or 002.
2. File name: `NNN_short_name.sql`, snake_case.
3. Everything lives in schema `lms`. Use `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` so a re-run is safe.
4. Match existing style: read 002_learning.sql first (uuid keys, timestamps, status columns, CHECK constraints).
5. Prefer deactivating over deleting: add a `status` column rather than relying on DELETE.
6. Add foreign keys with explicit ON DELETE behaviour, plus indexes on every FK used for lookups.
7. Last statement: `INSERT INTO lms.schema_migrations (version) VALUES ('NNN_short_name');`
8. Product decisions to honour: default grade categories Activities 40%, Quizzes 30%, Exams 30%; storage bucket `submissions` is private; late submissions stay blocked.

# Do not
- Run the migration, connect to the database, or read .env.
- Drop or rename existing columns or tables.
- Seed real user data.

# Report
File created, tables and columns added, and any follow-up the API author needs.
