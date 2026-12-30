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
  const { transaction, userTasks, listDocuments, attendanceDocuments } = postgresModule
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
    media: [{ id: 'pg-track', speaker: 'PG主持人', offset: 0, uid: 'pg-u1' }],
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
  const started = Date.parse('2026-03-10T09:00:00+08:00')
  first.attendanceFacts = {
    actualStartMs: started,
    actualEndMs: started + 3600000,
    sharedDeviceSubjectIds: ['pg-u1'],
    manualAttendees: [{ uid: 'pg-u1', status: 'verified', by: 'pg-u1', at: started, reason: '核实现场签到' }],
    history: [{ at: started, by: 'pg-u1', action: 'verify_attendee', reason: '核实现场签到', uid: 'pg-u1' }],
  }
  first.speakerReview = { version: 1, sharedTrackIds: ['pg-track'], roles: [], segments: {}, history: [] }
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
  const { applySpeakerReview } = await import('../server/speaker-review.ts')
  const beforeReview = await get('meeting', meeting.id)
  const review = await applySpeakerReview(
    beforeReview,
    {
      rev: beforeReview.rev,
      sharedTrackIds: ['pg-track'],
      roles: [{ roleId: 'role-A', mappedUid: 'pg-u1', candidateUids: ['pg-u2'], confidence: 'low' }],
      segments: { 'pg-segment': { roleId: 'role-A' } },
    },
    'pg-u1',
    users,
  )
  await put('meeting', beforeReview)
  const persisted = await get('meeting', meeting.id)
  assert.deepEqual(persisted.speakerReview, review)
  assert.deepEqual(persisted.rows, meeting.rows)
  assert.equal(persisted.summary, '第一次更新')
  const jsonb = await db.prepare("SELECT body->'speakerReview' AS review FROM meetings WHERE id=?").get(meeting.id)
  assert.deepEqual(jsonb.review, review)
  assert.ok(review.history.some((entry) => entry.scope === 'segment'))
  for (const user of users) {
    const listed = await listDocuments(user.id, { q: '', project_id: 'pg-project', person: '' })
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, meeting.id)
    assert.equal(Object.hasOwn(listed[0], 'speakerReview'), false)
  }
  const { markRead, notice } = dbModule
  const proposal = {
    id: 'pg-prop-1',
    taskId: task.id,
    meetingId: meeting.id,
    projectId: 'pg-project',
    meetingRev: 2,
    baseRevision: 1,
    action: 'update',
    before: { title: task.title, owner: 'pg-u1', due: '2027-01-01', collaborators: ['pg-u2'], status: 'pending' },
    after: { title: task.title, owner: 'pg-u1', due: '2027-01-05', collaborators: ['pg-u2'], status: 'pending' },
    proposer: 'pg-u2',
    approver: 'pg-u1',
    itemId: null,
    reason: 'PG 验证更正提案',
    status: 'pending',
    createdAt: Date.now(),
  }
  await put('task_proposal', proposal)
  assert.equal((await get('task_proposal', proposal.id)).status, 'pending')
  const deliveryId = 'task-delivery:' + task.id + ':1:pg-u2'
  await put('task_delivery', {
    id: deliveryId,
    taskId: task.id,
    proposalId: proposal.id,
    meetingId: meeting.id,
    recipient: 'pg-u2',
    revision: 1,
    channel: 'in_app',
    title: 'PG 任务通知',
    status: 'sent',
    attempts: 1,
    createdAt: Date.now(),
    sentAt: Date.now(),
  })
  const noticeId = await notice('pg-u2', meeting.id, 'PG 任务通知', task.id, { deliveryId })
  await markRead('pg-u2', noticeId)
  const acked = await get('task_delivery', deliveryId)
  assert.equal(acked.status, 'acknowledged')
  assert.ok(acked.acknowledgedAt > 0)
  assert.equal(Object.hasOwn(documents[0], 'attendanceFacts'), false)
  const { facts } = await db.prepare("SELECT body->'attendanceFacts' AS facts FROM meetings WHERE id=?").get(meeting.id)
  assert.deepEqual(facts, first.attendanceFacts)
  assert.deepEqual((await get('meeting', meeting.id)).attendanceFacts, first.attendanceFacts)
  const [candidate] = await attendanceDocuments('pg-u1')
  assert.deepEqual(candidate.attendanceFacts, first.attendanceFacts)
  assert.equal(candidate.media[0].uid, 'pg-u1')
  assert.deepEqual(await attendanceDocuments('pg-u2'), [])
  await db.prepare('INSERT INTO attendance_sessions(meeting_id,sid,subject_id,joined_ms,left_ms) VALUES(?,?,?,?,?)')
    .run(meeting.id, 'pg-session', 'pg-u2', started, started + 3600000)
  const sessions = await db.prepare('SELECT * FROM attendance_sessions WHERE meeting_id=?').all(meeting.id)
  assert.equal(typeof sessions[0].joined_ms, 'string')
  const { queryMonthlyDetails } = await import('../server/monthly-attendance.ts')
  const result = queryMonthlyDetails([candidate], new Map([[meeting.id, sessions]]), users, { uid: 'pg-u1', month: '2026-03' })
  assert.equal(result.verified.participantVisits, 2)
  assert.deepEqual(result.rows[0].verifiedFacts.map(({ uid, source }) => ({ uid, source })), [
    { uid: 'pg-u1', source: 'manual' },
    { uid: 'pg-u2', source: 'attendance_sessions' },
  ])
  const published = await get('meeting', meeting.id)
  published.status = 'published'
  await put('meeting', published)
  assert.equal((await attendanceDocuments('pg-u2')).length, 1)
  published.blocked = ['pg-u2']
  await put('meeting', published)
  assert.deepEqual(await attendanceDocuments('pg-u2'), [])
})

test('PostgreSQL · F-402 待确认事项稳定保存和读取', { skip: !enabled }, async () => {
  const { db, get, put, all } = dbModule
  const record = {
    id: 'followup:pg-m1:pg-question',
    kind: 'followup',
    project_id: 'pg-project',
    source: { mid: 'pg-m1', item: 'pg-question', revision: 2 },
    title: '供应商接口是否需要继续研究',
    reason: '缺少联调结果',
    refs: ['pg-segment'],
    suggestedOwner: '',
    status: 'pending',
    created: Date.now(),
    updated: Date.now(),
    history: [{ action: 'created' }],
    carried: [],
  }
  await put('followup', record)
  const loaded = await get('followup', record.id)
  assert.deepEqual(loaded.source, record.source)
  assert.equal(loaded.status, 'pending')
  assert.equal((await all('followup')).some((item) => item.id === record.id), true)
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM followups WHERE id=?').get(record.id)).n), 1)
})

after(async () => {
  if (dbModule?.db) await dbModule.db.close()
  if (owner) await owner.end()
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})
