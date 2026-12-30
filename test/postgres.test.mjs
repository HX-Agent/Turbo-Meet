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

test('PostgreSQL 璺?鏉╀胶些閵嗕椒绨ㄩ崝鈥虫礀濠婃哎鈧椒绱扮拋顔肩摍鐞涖劊鈧礁鑻熼崣鎴犲閺堫剙鎷版禒璇插娴滃娆?, { skip: !enabled }, async () => {
  const { db, get, put } = dbModule
  const { transaction, userTasks, listDocuments, attendanceDocuments } = postgresModule
  const users = [
    { id: 'pg-u1', name: 'PG娑撶粯瀵旀禍?, admin: false, aliases: [], department: '' },
    { id: 'pg-u2', name: 'PG閹存劕鎲?, admin: false, aliases: [], department: '' },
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
    title: 'PostgreSQL 闂嗗棙鍨氬ù瀣槸',
    status: 'review',
    rev: 1,
    start: Date.now(),
    scheduled: Date.now(),
    rsvp: {},
    blocked: [],
    guest: null,
    media: [{ id: 'pg-track', speaker: 'PG娑撶粯瀵旀禍?, offset: 0, uid: 'pg-u1' }],
    rows: [{ id: 'pg-segment', track: 'pg-track', at: 0, speaker: 'PG娑撶粯瀵旀禍?, text: '娴兼俺顔呴崢鐔告瀮', source: 'audio' }],
    items: [],
    summary: '娴兼俺顔呴幗妯款洣',
    context: {},
  }
  await put('meeting', meeting)
  const loaded = await get('meeting', meeting.id)
  assert.equal(loaded.rows[0].text, '娴兼俺顔呴崢鐔告瀮')
  assert.equal(loaded.media[0].id, 'pg-track')
  const first = await get('meeting', meeting.id)
  const second = await get('meeting', meeting.id)
  first.summary = '缁楊兛绔村▎鈩冩纯閺?
  const started = Date.parse('2026-03-10T09:00:00+08:00')
  first.attendanceFacts = {
    actualStartMs: started,
    actualEndMs: started + 3600000,
    sharedDeviceSubjectIds: ['pg-u1'],
    manualAttendees: [{ uid: 'pg-u1', status: 'verified', by: 'pg-u1', at: started, reason: '閺嶇鐤勯悳鏉挎簚缁涙儳鍩? }],
    history: [{ at: started, by: 'pg-u1', action: 'verify_attendee', reason: '閺嶇鐤勯悳鏉挎簚缁涙儳鍩?, uid: 'pg-u1' }],
  }
  first.speakerReview = { version: 1, sharedTrackIds: ['pg-track'], roles: [], segments: {}, history: [] }
  await put('meeting', first)
  second.summary = '鏉╁洦婀￠弴瀛樻煀'
  await assert.rejects(put('meeting', second), (error) => error.status === 409)

  const task = {
    id: 'pg-task-1',
    title: '妤犲矁鐦?PostgreSQL 娴犺濮?,
    owner: 'pg-u1',
    host: 'pg-u1',
    collaborators: ['pg-u2'],
    project_id: 'pg-project',
    mid: meeting.id,
    status: 'pending',
    due: '2027-01-01',
    history: [{ title: '閸掓繂顫愭禒璇插' }],
  }
  await put('task', task)
  assert.equal((await userTasks('pg-u1')).length, 1)
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM task_events WHERE task_id=?').get(task.id)).n), 1)
  const documents = await listDocuments('pg-u1', { q: '閸樼喐鏋?, project_id: 'pg-project', person: '' })
  assert.equal(documents.length, 1)
  assert.equal(documents[0].summary, '缁楊兛绔村▎鈩冩纯閺?)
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
  assert.equal(persisted.summary, '缁楊兛绔村▎鈩冩纯閺?)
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
    reason: 'PG 妤犲矁鐦夐弴瀛橆劀閹绘劖顢?,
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
    title: 'PG 娴犺濮熼柅姘辩叀',
    status: 'sent',
    attempts: 1,
    createdAt: Date.now(),
    sentAt: Date.now(),
  })
  const noticeId = await notice('pg-u2', meeting.id, 'PG 娴犺濮熼柅姘辩叀', task.id, { deliveryId })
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
  // F-406: Integration sandbox metadata JSONB roundtrip and forbidden transcript audit.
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

test('PostgreSQL 璺?F-402 瀵板懐鈥樼拋銈勭皑妞ゅ湱菙鐎规矮绻氱€涙ê鎷扮拠璇插絿', { skip: !enabled }, async () => {
  const { db, get, put, all } = dbModule
  const record = {
    id: 'followup:pg-m1:pg-question',
    kind: 'followup',
    project_id: 'pg-project',
    source: { mid: 'pg-m1', item: 'pg-question', revision: 2 },
    title: '娓氭稑绨查崯鍡樺复閸欙絾妲搁崥锕傛付鐟曚胶鎴风紒顓犵埡缁?,
    reason: '缂傚搫鐨懕鏃囩殶缂佹挻鐏?,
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
