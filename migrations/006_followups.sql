-- Stable records for unresolved questions. The source item identity is kept in
-- body so a repeated publish remains idempotent without changing meeting minutes.
CREATE TABLE followups(
 id text PRIMARY KEY,
 body jsonb NOT NULL,
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE
);
CREATE INDEX followups_project_status ON followups((body->>'project_id'),(body->>'status'));
CREATE INDEX followups_source ON followups((body->'source'->>'mid'),(body->'source'->>'item'));
GRANT SELECT,INSERT,UPDATE,DELETE ON followups TO ameet_app;
