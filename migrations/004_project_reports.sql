CREATE TABLE meeting_effort (
 meeting_id text PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
 totals jsonb NOT NULL
);
CREATE TABLE report_snapshots (
 id text PRIMARY KEY,
 owner_id text NOT NULL REFERENCES users(id),
 project_id text NOT NULL REFERENCES projects(id),
 period text NOT NULL CHECK(period IN ('week','month','quarter')),
 from_day text NOT NULL,
 created_ms bigint NOT NULL,
 slot text NOT NULL,
 body jsonb NOT NULL,
 UNIQUE(owner_id,project_id,period,from_day,slot)
);
CREATE INDEX reports_by_owner ON report_snapshots(owner_id,project_id,created_ms DESC);
CREATE TABLE report_subscriptions (
 owner_id text NOT NULL REFERENCES users(id),
 project_id text NOT NULL REFERENCES projects(id),
 period text NOT NULL CHECK(period IN ('week','month','quarter')),
 next_day text NOT NULL,
 PRIMARY KEY(owner_id,project_id,period)
);
CREATE INDEX scheduled_reports ON report_subscriptions(next_day);
GRANT SELECT,INSERT ON meeting_effort,report_snapshots TO ameet_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON report_subscriptions TO ameet_app;
