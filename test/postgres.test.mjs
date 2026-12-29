import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from 'pg'

const enabled = process.env.AMEET_PG_TEST === '1'
let owner
let dbModule
let postgresModule
let tempDir
let passwordFile

async function prepareDatabase() {
  const ownerPassword = process.env.AMEET_PG_PASSWORD || 'postgres'
  const appPassword = 'ameet_test_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  owner = new Client({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'ameet',
    user: process.env.PGOWNER || 'postgres',
    password: ownerPassword,
  })
  await owner.connect()
  await owner.query('DROP SCHEMA public CASCADE')
  await owner.query('CREATE SCHEMA public')
  await owner.query('GRANT ALL ON SCHEMA public TO postgres')
  await owner.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz DEFAULT now())')
  await owner.query(
    "DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ameet_app') THEN ALTER ROLE ameet_app PASSWORD '" +
      appPassword +
      "'; ELSE CREATE ROLE ameet_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '" +
      appPassword +
      "'; END IF; END $$",
  )
  for (const file of fs.readdirSync('migrations').filter((name) => /^\d+.*\.sql$/.test(name)).sort()) {
    const sql = fs.readFileSync(path.join('migrations', file), 'utf8').replaceAll('\r\n', '\n')
    await owner.query(sql)
    const { createHash } = await import('node:crypto')
    await owner.query('INSERT INTO schema_migrations(name,digest) VALUES($1,$2)', [
      file,
      createHash('sha256').update(sql).digest('hex'),
    ])
  }
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ameet-pg-'))
  passwordFile = path.join(tempDir, 'db-password')
  fs.writeFileSync(passwordFile, appPassword + '\n', { mode: 0o600 })
  Object.assign(process.env, {
    AMEET_SERVER: '1',
    DEMO: 'false',
    AMEET_INTERNET_TRIAL: '0',
    HOST: '127.0.0.1',
    PORT: '3860',
    BASE_URL: 'https://localhost',
    DATA_DIR: tempDir,
    PGHOST: process.env.PGHOST || '127.0.0.1',
    PGPORT: process.env.PGPORT || '5432',
    PGDATABASE: process.env.PGDATABASE || 'ameet',
    PGUSER: 'ameet_app',
    PGPASSWORD_FILE: passwordFile,
    LIVEKIT_INTERNAL_URL: 'ws://livekit:7880',
    LIVEKIT_PUBLIC_URL: 'wss://localhost',
    LIVEKIT_KEY_FILE: passwordFile,
    LIVEKIT_SECRET_FILE: passwordFile,
    ASR_MODEL_DIR: path.join(tempDir, 'models'),
    LOCAL_AI: 'false',
  })
  fs.mkdirSync(process.env.ASR_MODEL_DIR, { recursive: true })
  dbModule = await import('../server/db.js?postgres-test=' + Date.now())
  postgresModule = await import('../server/postgres.js')
}

if (enabled) await prepareDatabase()

test('PostgreSQL · 迁移、事务回滚、会议子表、并发版本和任务事件', { skip: !enabled }, async () => {
  const { db, get, put } = dbModule
  const { transaction, userTasks, listDocuments } = postgresModule
  const users = [
    { id: 'pg-u1', name: 'PG主持人', admin: false, aliases: [], department: '' },
    { id: 'pg-u2', name: 'PG成员', admin: false, aliases: [], department: '' },
  ]
  for (const user of users) await put('user', user)
  await assert.rejects(
    transaction(async () => {
      await db.prepare('INSERT INTO metadata(id,body) VALUES(?,?)').run('pg-rollback', { id: 'pg-rollback' })
      throw Error('rollback')
    }),
    /rollback/,
  )
  assert.equal(await get('meta', 'pg-rollback'), undefined)

  const meeting = {
    id: 'pg-m1',
    host: 'pg-u1',
    chair: 'pg-u1',
    participants: ['pg-u2'],
    project_id: 'pg-project',
    title: 'PostgreSQL 集成测试',
    status: 'review',
    rev: 1,
    start: Date.now(),
    scheduled: Date.now(),
    rsvp: {},
    blocked: [],
    guest: null,
    media: [{ id: 'pg-track', speaker: 'PG主持人', offset: 0 }],
    rows: [{ id: 'pg-segment', track: 'pg-track', at: 0, speaker: 'PG主持人', text: '会议原文', source: 'audio' }],
    items: [],
    summary: '会议摘要',
    context: {},
  }
  await put('meeting', meeting)
  const loaded = await get('meeting', meeting.id)
  assert.equal(loaded.rows[0].text, '会议原文')
  assert.equal(loaded.media[0].id, 'pg-track')
  const first = await get('meeting', meeting.id)
  const second = await get('meeting', meeting.id)
  first.summary = '第一次更新'
  await put('meeting', first)
  second.summary = '过期更新'
  await assert.rejects(put('meeting', second), (error) => error.status === 409)

  const task = {
    id: 'pg-task-1',
    title: '验证 PostgreSQL 任务',
    owner: 'pg-u1',
    host: 'pg-u1',
    collaborators: ['pg-u2'],
    project_id: 'pg-project',
    mid: meeting.id,
    status: 'pending',
    due: '2027-01-01',
    history: [{ title: '初始任务' }],
  }
  await put('task', task)
  assert.equal((await userTasks('pg-u1')).length, 1)
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM task_events WHERE task_id=?').get(task.id)).n), 1)
  const documents = await listDocuments('pg-u1', { q: '原文', project_id: 'pg-project', person: '' })
  assert.equal(documents.length, 1)
  assert.equal(documents[0].summary, '第一次更新')
  assert.equal(documents[0].matched, true)

  // F-406: Integration sandbox metadata JSONB roundtrip and TRANSCRIPT_FORBIDDEN audit_log persistence
  const sandbox = await import('../server/integration-sandbox.ts')
  await sandbox.configureSandbox('pg-u1', { reset: true, allowedProjects: ['pg-project'] })
  const fx = sandbox.fixedIntegrationFixtures()
  const pgBind = await sandbox.bindLocalIdentity('pg-u1', {
    ...fx.identityBind,
    internalUid: 'pg-u2',
    requestId: 'req-pg-bind-1',
    idempotencyKey: 'idem-pg-bind-1',
  })
  assert.equal(pgBind.ok, true)
  const pgDispatch = await sandbox.dispatchLocalTask('pg-u1', {
    ...fx.taskCreate,
    taskId: 'pg-ext-task-1',
    meetingId: meeting.id,
    projectId: 'pg-project',
    actorUid: 'pg-u1',
    requestId: 'req-pg-task-1',
    idempotencyKey: 'idem-pg-task-1',
    payload: { ...fx.taskCreate.payload, owner: 'pg-u2', collaborators: ['pg-u1'] },
  })
  assert.equal(pgDispatch.ok, true)
  const pgProbe = await sandbox.queryLocalResource('pg-u1', {
    tenantId: fx.tenantId,
    source: fx.source,
    requestId: 'req-pg-probe-1',
    resourceKind: 'transcript',
    resourceId: meeting.id,
  })
  assert.equal(pgProbe.ok, false)
  assert.equal(pgProbe.error.code, 'TRANSCRIPT_FORBIDDEN')
  const pgSandboxState = await sandbox.readSandboxState()
  assert.equal(Object.keys(pgSandboxState.identities).length, 1)
  assert.equal(Object.keys(pgSandboxState.tasks).length, 1)
  const pgAudit = await db
    .prepare("SELECT body FROM audit_log WHERE body->>'action'='拦截外部越权索取原文' ORDER BY seq DESC LIMIT 1")
    .get()
  assert.ok(pgAudit)
  assert.match(pgAudit.body.details, /req-pg-probe-1/)
})

after(async () => {
  if (dbModule?.db) await dbModule.db.close()
  if (owner) await owner.end()
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})
