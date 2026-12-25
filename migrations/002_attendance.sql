-- LiveKit session identifiers change on reconnect. Keep connections separate until aggregation.
CREATE TABLE attendance_sessions(
  meeting_id text NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  sid text NOT NULL,
  subject_id text NOT NULL,
  joined_ms bigint,
  last_seen_ms bigint,
  left_ms bigint,
  joined_event text,
  left_event text,
  PRIMARY KEY(meeting_id,sid)
);
GRANT SELECT,INSERT,UPDATE,DELETE ON attendance_sessions TO ameet_app;
