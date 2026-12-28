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

  // Verify 007_task_delivery.sql tables and PG markRead delivery acknowledgement sync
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
})

after(async () => {
  if (dbModule?.db) await dbModule.db.close()
  if (owner) await owner.end()
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})
