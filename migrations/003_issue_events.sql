-- Only immutable event identities are referenced. Published item rows are rebuilt on revision.
CREATE TABLE issue_events (
  id text PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  project_id text NOT NULL REFERENCES projects(id),
  issue_mid text NOT NULL REFERENCES meetings(id),
  issue_item text NOT NULL,
  source_mid text NOT NULL REFERENCES meetings(id),
  source_item text NOT NULL,
  action text NOT NULL CHECK(action IN ('link','unlink','replace','undo')),
  link_id text REFERENCES issue_events(id),
  previous_id text REFERENCES issue_events(id),
  actor text NOT NULL REFERENCES users(id),
  at_ms bigint NOT NULL,
  CHECK ((action='link') = (link_id IS NULL)),
  CHECK ((action IN ('replace','undo')) = (previous_id IS NOT NULL))
);
CREATE INDEX issue_project_events ON issue_events(project_id,seq);
GRANT SELECT,INSERT ON issue_events TO ameet_app;
