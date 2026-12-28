-- Meeting task corrections remain proposals until the original dispatcher approves them.
CREATE TABLE task_change_proposals(
 id text PRIMARY KEY,
 seq bigint GENERATED ALWAYS AS IDENTITY,
 body jsonb NOT NULL,
 task_id text GENERATED ALWAYS AS (body->>'taskId') STORED NOT NULL REFERENCES tasks,
 meeting_id text GENERATED ALWAYS AS (body->>'meetingId') STORED NOT NULL REFERENCES meetings,
 approver_id text GENERATED ALWAYS AS (body->>'approver') STORED NOT NULL REFERENCES users,
 status text GENERATED ALWAYS AS (body->>'status') STORED NOT NULL CHECK(status IN ('pending','approved','rejected','applied'))
);
CREATE INDEX task_proposals_by_approver ON task_change_proposals(approver_id,status,seq DESC);
CREATE INDEX task_proposals_by_task ON task_change_proposals(task_id,seq DESC);

-- In-app delivery is durable and independently retryable per recipient.
CREATE TABLE task_deliveries(
 id text PRIMARY KEY,
 seq bigint GENERATED ALWAYS AS IDENTITY,
 body jsonb NOT NULL,
 task_id text GENERATED ALWAYS AS (body->>'taskId') STORED NOT NULL REFERENCES tasks,
 recipient_id text GENERATED ALWAYS AS (body->>'recipient') STORED NOT NULL REFERENCES users,
 status text GENERATED ALWAYS AS (body->>'status') STORED NOT NULL CHECK(status IN ('pending','sent','acknowledged','failed'))
);
CREATE INDEX task_deliveries_by_recipient ON task_deliveries(recipient_id,status,seq DESC);
CREATE INDEX task_deliveries_by_task ON task_deliveries(task_id,seq DESC);

GRANT SELECT,INSERT,UPDATE,DELETE ON task_change_proposals,task_deliveries TO ameet_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ameet_app;
