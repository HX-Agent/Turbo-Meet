-- Preserve login names and legacy text IDs. All meeting child rows are scoped by meeting_id.
CREATE TABLE users (
 id text PRIMARY KEY, seq bigint GENERATED ALWAYS AS IDENTITY, body jsonb NOT NULL,
 display_name text GENERATED ALWAYS AS (body->>'name') STORED NOT NULL,
 is_admin boolean GENERATED ALWAYS AS ((body->>'admin')::boolean) STORED,
 CHECK (id=body->>'id')
);
CREATE TABLE sessions(hash text PRIMARY KEY,uid text NOT NULL REFERENCES users(id),expires bigint NOT NULL,kind text NOT NULL CHECK(kind IN ('web','agent')));
CREATE INDEX session_expiry ON sessions(expires);
CREATE UNIQUE INDEX personal_token ON sessions(uid) WHERE kind='agent';
CREATE TABLE projects(id text PRIMARY KEY);
CREATE TABLE meetings(
 id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL, generation bigint NOT NULL DEFAULT 1,
 host_id text GENERATED ALWAYS AS (body->>'host') STORED NOT NULL REFERENCES users(id),
 project_id text GENERATED ALWAYS AS (body->>'project_id') STORED NOT NULL REFERENCES projects(id),
 title text GENERATED ALWAYS AS (body->>'title') STORED NOT NULL,
 status text GENERATED ALWAYS AS (body->>'status') STORED NOT NULL CHECK(status IN ('scheduled','live','processing','review','published','cancelled','failed')),
 rev integer GENERATED ALWAYS AS ((body->>'rev')::int) STORED NOT NULL,
 scheduled_ms bigint GENERATED ALWAYS AS ((body->>'start')::bigint) STORED NOT NULL, CHECK(id=body->>'id')
);
CREATE INDEX project_timeline ON meetings(project_id,scheduled_ms DESC);
CREATE TABLE meeting_members(
 meeting_id text REFERENCES meetings, user_id text REFERENCES users, role text NOT NULL, rsvp text, blocked boolean NOT NULL,
 PRIMARY KEY(meeting_id,user_id)
);
CREATE INDEX member_meetings ON meeting_members(user_id,meeting_id);
CREATE TABLE invitations(meeting_id text PRIMARY KEY REFERENCES meetings,token_hash text UNIQUE NOT NULL,expires_ms bigint NOT NULL);
CREATE TABLE consent_events(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, meeting_id text REFERENCES meetings, subject_id text NOT NULL, scope text NOT NULL, accepted_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE tracks(meeting_id text REFERENCES meetings,id text NOT NULL,ordinal int,body jsonb NOT NULL,
 start_ms bigint GENERATED ALWAYS AS (round((body->>'offset')::numeric*1000)::bigint) STORED,PRIMARY KEY(meeting_id,id), UNIQUE(id));
CREATE TABLE segments(meeting_id text REFERENCES meetings,id text NOT NULL,ordinal int,body jsonb NOT NULL,
 track_id text GENERATED ALWAYS AS (body->>'track') STORED,
 start_ms bigint GENERATED ALWAYS AS (round((body->>'at')::numeric*1000)::bigint) STORED, PRIMARY KEY(meeting_id,id),
 FOREIGN KEY(meeting_id,track_id) REFERENCES tracks(meeting_id,id) DEFERRABLE INITIALLY DEFERRED);
CREATE INDEX ordered_segments ON segments(meeting_id,ordinal);
CREATE TABLE meeting_drafts(meeting_id text PRIMARY KEY REFERENCES meetings,revision int NOT NULL,content jsonb NOT NULL);
CREATE TABLE minutes(meeting_id text PRIMARY KEY REFERENCES meetings,revision int NOT NULL,content jsonb NOT NULL);
CREATE TABLE minute_items(meeting_id text REFERENCES minutes, id text,body jsonb NOT NULL, PRIMARY KEY(meeting_id,id));
CREATE TABLE item_evidence(meeting_id text,item_id text,segment_id text,ordinal int NOT NULL,
 PRIMARY KEY(meeting_id,item_id,ordinal),FOREIGN KEY(meeting_id,item_id) REFERENCES minute_items,FOREIGN KEY(meeting_id,segment_id) REFERENCES segments DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE tasks(id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL,generation bigint NOT NULL DEFAULT 1,
 owner_id text GENERATED ALWAYS AS (body->>'owner') STORED NOT NULL REFERENCES users,
 meeting_id text GENERATED ALWAYS AS (body->>'mid') STORED NOT NULL REFERENCES meetings,
 project_id text GENERATED ALWAYS AS (body->>'project_id') STORED NOT NULL REFERENCES projects,
 status text GENERATED ALWAYS AS (body->>'status') STORED NOT NULL);
CREATE INDEX open_tasks ON tasks(project_id,owner_id) WHERE status<>'done';
CREATE TABLE task_events(task_id text REFERENCES tasks,revision int,body jsonb NOT NULL,PRIMARY KEY(task_id,revision));
CREATE TABLE notices(id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL,
 user_id text GENERATED ALWAYS AS (body->>'uid') STORED REFERENCES users,
 meeting_id text GENERATED ALWAYS AS (body->>'mid') STORED REFERENCES meetings DEFERRABLE INITIALLY DEFERRED);
CREATE INDEX user_notices ON notices(user_id,seq DESC);
CREATE TABLE audit_log(id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL,meeting_id text GENERATED ALWAYS AS (body->>'mid') STORED);
CREATE INDEX meeting_audit ON audit_log(meeting_id,seq DESC);
CREATE TABLE versions(id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL,meeting_id text GENERATED ALWAYS AS (body->>'mid') STORED REFERENCES meetings);
CREATE TABLE requests(id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL);
CREATE TABLE metadata(id text PRIMARY KEY,seq bigint GENERATED ALWAYS AS IDENTITY,body jsonb NOT NULL);
CREATE TABLE jobs(id text PRIMARY KEY,mid text REFERENCES meetings DEFERRABLE INITIALLY DEFERRED,type text NOT NULL,payload jsonb NOT NULL,state text NOT NULL,attempt int NOT NULL,due bigint NOT NULL,error text,seq bigint GENERATED ALWAYS AS IDENTITY);
CREATE INDEX ready_jobs ON jobs(due,seq) WHERE state='waiting';
CREATE INDEX meeting_jobs ON jobs(mid);
CREATE TABLE legacy_ids(space text,kind text,old_id text,new_id text NOT NULL,digest text NOT NULL,PRIMARY KEY(space,kind,old_id),UNIQUE(kind,new_id));
CREATE VIEW meeting_documents AS
 SELECT m.id,m.seq,m.generation,m.body ||
 jsonb_build_object('rows',COALESCE((SELECT jsonb_agg(s.body ORDER BY ordinal) FROM segments s WHERE s.meeting_id=m.id),'[]'::jsonb),
 'media',COALESCE((SELECT jsonb_agg(t.body ORDER BY ordinal) FROM tracks t WHERE t.meeting_id=m.id),'[]'::jsonb)) ||
 COALESCE(d.content,p.content,'{"summary":"","items":[]}'::jsonb) AS body
 FROM meetings m LEFT JOIN meeting_drafts d ON m.id=d.meeting_id LEFT JOIN minutes p ON m.id=p.meeting_id;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ameet_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON users,sessions,projects,meetings,meeting_members,invitations,tracks,segments,meeting_drafts,minutes,minute_items,item_evidence,tasks,notices,versions,requests,metadata,jobs TO ameet_app;
GRANT INSERT,SELECT ON audit_log,task_events,consent_events TO ameet_app;
GRANT SELECT ON meeting_documents,schema_migrations TO ameet_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ameet_app;
