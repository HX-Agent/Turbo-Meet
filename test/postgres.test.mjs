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
  const { verifyAppliedMigrations } = await import('../server/migrations.js')
  assert.equal((await verifyAppliedMigrations(db)).latest, '005_model_calls.sql')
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
})

test('PostgreSQL · 出席、跨会事项、报告、作业和模型计量', { skip: !enabled }, async () => {
  const { db, put, enqueue, now } = dbModule
  const [{ sampleAttendance, attendance }, issues, reports, models] = await Promise.all([
    import('../server/attendance.js?postgres-modules=' + Date.now()),
    import('../server/issues.js?postgres-modules=' + Date.now()),
    import('../server/reports.js?postgres-modules=' + Date.now()),
    import('../server/models.ts?postgres-modules=' + Date.now()),
  ])
  const { ParticipantInfo_State } = await import('livekit-server-sdk')

  const project = 'pg-modules-project'
  const started = now() - 45 * 60 * 1000
  const baseMeeting = (id, title, start, items, startedAt = start) => ({
    id,
    host: 'pg-u1',
    chair: 'pg-u1',
    participants: ['pg-u2'],
    project_id: project,
    title,
    status: 'published',
    rev: 1,
    start,
    scheduled: start,
    started: startedAt,
    ended: startedAt + 30 * 60 * 1000,
    published: startedAt + 31 * 60 * 1000,
    rsvp: {},
    blocked: [],
    guest: null,
    media: [],
    rows: [],
    items,
    summary: 'PostgreSQL 模块回归',
    context: {},
  })
  const root = baseMeeting('pg-root', 'PG 跨会问题', started - 7 * 86400000, [
    { id: 'pg-question', kind: 'question', title: '接口验收标准待确认', reason: '', refs: [], state: 'include' },
  ], started - 7 * 86400000)
  const source = baseMeeting('pg-source', 'PG 跨会决策', started, [
    {
      id: 'pg-decision',
      kind: 'decision',
      title: '采用自动化验收清单',
      reason: '',
      refs: [],
      state: 'include',
      confirmation: { by: 'pg-u1', at: started + 1 },
    },
  ])
  await put('meeting', root)
  await put('meeting', source)

  const at = started + 2 * 60 * 1000
  await sampleAttendance(
    source.id,
    [{ sid: 'pg-attendance-sid', identity: 'pg-u1', joinedAtMs: started, state: ParticipantInfo_State.ACTIVE }],
    at,
  )
  await db
    .prepare('UPDATE attendance_sessions SET left_ms=? WHERE meeting_id=? AND sid=?')
    .run(started + 20 * 60 * 1000, source.id, 'pg-attendance-sid')
  const attendanceResult = await attendance({ ...source, started, ended: started + 30 * 60 * 1000 })
  assert.equal(attendanceResult.members[0].uid, 'pg-u1')
  assert.equal(attendanceResult.members[0].ms, 20 * 60 * 1000)

  await issues.changeIssue(project, 'pg-u1', {
    action: 'link',
    issue: { mid: root.id, item: 'pg-question' },
    source: { mid: source.id, item: 'pg-decision' },
  })
  const issueIndex = await issues.projectIndex(project, 'pg-u1')
  const tracked = issueIndex.issues.find((item) => item.mid === root.id && item.item === 'pg-question')
  assert.equal(tracked.updates[0].item, 'pg-decision')

  const jobId = await enqueue(source.id, 'caption', { track: 'pg-track', to: 12 }, 'pg-job')
  assert.equal(jobId, 'pg-job')
  await enqueue(source.id, 'caption', { track: 'pg-track', to: 18 }, 'pg-job')
  const job = await db.prepare('SELECT payload,state FROM jobs WHERE id=?').get('pg-job')
  assert.deepEqual(job.payload, { track: 'pg-track', to: 12 })
  assert.equal(job.state, 'waiting')

  const day = new Date(started + 8 * 3600000).toISOString().slice(0, 10)
  const month = day.slice(0, 7) + '-01'
  const report = await reports.saveReport('pg-u1', { project, period: 'month', date: month })
  assert.match(report.id, /^[0-9a-f-]{36}$/)
  const loadedReport = await reports.readReport('pg-u1', {
    project,
    period: 'month',
    date: month,
    snapshot: report.id,
  })
  assert.equal(loadedReport.history[0].id, report.id)
  await reports.subscribe('pg-u1', { project, period: 'month', enabled: true })
  const currentReport = await reports.readReport('pg-u1', { project, period: 'month', date: month })
  assert.equal(currentReport.subscriptions.length, 1)
  await reports.subscribe('pg-u1', { project, period: 'month', enabled: false })

  await models.measured(
    { kind: 'llm', id: 'pg-test', model: 'fixture', inputPerMillion: 1, outputPerMillion: 2 },
    'PostgreSQL 回归',
    async (meter) => {
      meter.input = 12
      meter.output = 5
      return 'ok'
    },
  )
  const dashboard = await models.modelDashboard()
  const usage = dashboard.stats.find((row) => row.model === 'pg-test / fixture')
  assert.equal(usage.calls, 1)
  assert.equal(usage.inputs, 12)
  assert.equal(usage.outputs, 5)
})

after(async () => {
  if (dbModule?.db) await dbModule.db.close()
  if (owner) await owner.end()
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})
