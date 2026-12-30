import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import { randomUUID, randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto'
import { cfg, media } from './config.ts'
import { EventEmitter } from 'node:events'
import { AsyncLocalStorage } from 'node:async_hooks'
fs.mkdirSync(media, { recursive: true })
const pg = cfg.serverMode ? await import('./postgres.js') : null
export const db = pg ? pg.db : new DatabaseSync(cfg.dir + '/ameet.sqlite')
if (!pg)
  db.exec(`
 PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS records (kind TEXT, id TEXT, body TEXT NOT NULL,PRIMARY KEY(kind,id));
 CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY,uid TEXT,expires INTEGER,kind TEXT);
 CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,mid TEXT,type TEXT,payload TEXT,state TEXT,attempt INTEGER,due INTEGER,error TEXT);
 CREATE INDEX IF NOT EXISTS due ON jobs(state,due);
 CREATE INDEX IF NOT EXISTS jobMeeting ON jobs(mid);
`)
export const id = () => randomUUID()
export const secret = () => randomBytes(32).toString('base64url')
export const hash = (s) => createHash('sha256').update(s).digest('hex')
export const now = () => Date.now()
export function check(ok, msg = '操作失败', status = 400) {
  if (!ok) throw Object.assign(new Error(msg), { status })
}
export function password(p, salt = secret()) {
  return salt + ':' + scryptSync(p, salt, 32).toString('hex')
}
export function valid(p, pw) {
  return !!pw && timingSafeEqual(Buffer.from(password(p, pw.split(':')[0])), Buffer.from(pw))
}
export const all = (kind) =>
  pg
    ? pg.read(kind)
    : db
        .prepare('SELECT body FROM records WHERE kind=? ORDER BY rowid DESC')
        .all(kind)
        .map((x) => JSON.parse(x.body))
export function get(kind, key) {
  if (pg) return pg.read(kind, key, true)
  const row = db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind, key)
  return row && JSON.parse(row.body)
}
export const events = new EventEmitter()
events.setMaxListeners(0)
const notify = new Set()
const transactions = new AsyncLocalStorage()
let tail = Promise.resolve()
export function signal(uid) {
  const tx = transactions.getStore()
  if (tx?.active) return tx.notify.add(uid)
  notify.add(uid)
  queueMicrotask(() => {
    for (const key of notify) events.emit(key)
    notify.clear()
  })
}
export async function put(kind, value, notifyMembers = true) {
  if (pg) await pg.save(kind, value)
  else
    db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body').run(
      kind,
      value.id,
      JSON.stringify(value),
    )
  if (kind === 'meeting' && notifyMembers) for (const uid of [value.host, ...value.participants]) signal(uid)
  if (kind === 'task') {
    signal(value.owner)
    signal(value.host)
    for (const uid of value.collaborators || []) signal(uid)
  }
  if (kind === 'task_proposal') {
    signal(value.approver)
    signal(value.proposer)
  }
  if (kind === 'task_delivery') signal(value.recipient)
  if (kind === 'notice') signal(value.uid)
  return value
}
export const drop = async (kind, key) =>
  pg ? pg.remove(kind, key) : db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, key)
export async function atomic(fn) {
  if (transactions.getStore()?.active) return fn()
  const tx = { active: true, notify: new Set() }
  const run = async () => {
    try {
      if (pg) return await pg.transaction(fn)
      db.exec('BEGIN IMMEDIATE')
      try {
        const v = await fn()
        db.exec('COMMIT')
        return v
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    } finally {
      tx.active = false
    }
  }
  const invoke = () => transactions.run(tx, run)
  const result = pg ? invoke() : tail.then(invoke)
  if (!pg) tail = result.catch(() => {})
  const value = await result
  for (const uid of tx.notify) signal(uid)
  return value
}
export async function audit(mid, by, action, details = '') {
  await put('audit', { id: id(), mid, by, action, details, time: now() })
}
export async function notice(uid, mid, title, task = null, options = {}) {
  const noticeId = options.id || id()
  await put('notice', {
    id: noticeId,
    uid,
    mid,
    title,
    task,
    deliveryId: options.deliveryId || null,
    time: now(),
    read: false,
  })
  return noticeId
}
export async function enqueue(mid, type, payload = {}, key = id()) {
  await db
    .prepare(
      "INSERT INTO jobs(id,mid,type,payload,state,attempt,due,error) VALUES(?,?,?,?,'waiting',0,?,NULL) ON CONFLICT(id) DO NOTHING",
    )
    .run(key, mid, type, JSON.stringify(payload), now())
  return key
}
export async function emit(mid, type, data = {}) {
  if (cfg.hook) await enqueue(mid, 'webhook', { type, meeting_id: mid, time: now(), ...data })
}
export const member = (m, uid) => m.host === uid || m.participants.includes(uid)
// Fetch metadata for list views. Reading the full document would aggregate every
// recording and transcript in the workspace at each SSE refresh.
export async function listDocuments(uid, query) {
  if (!pg) return all('meeting')
  return pg.listDocuments(uid, query)
}
export async function attendanceDocuments(uid) {
  return pg ? pg.attendanceDocuments(uid) : all('meeting')
}
export async function meetingHistory(kind, mid) {
  if (!['audit', 'version'].includes(kind)) throw Error('未知记录类型')
  if (!pg) return all(kind).filter((x) => x.mid === mid)
  const table = kind === 'audit' ? 'audit_log' : 'versions'
  return (
    await db.query('SELECT body FROM ' + table + ' WHERE meeting_id=$1 ORDER BY seq DESC', [mid])
  ).rows.map((r) => r.body)
}
export async function notifications(uid) {
  if (!pg)
    return all('notice')
      .filter((n) => n.uid === uid)
      .slice(0, 200)
  return (
    await db.query('SELECT body FROM notices WHERE user_id=$1 ORDER BY seq DESC LIMIT 200', [uid])
  ).rows.map((r) => r.body)
}
export async function markRead(uid, id) {
  if (pg) {
    const result = await db.query(
      "UPDATE notices SET body=jsonb_set(body,'{read}','true') WHERE user_id=$1 AND (body->>'read')='false' AND ($2::text IS NULL OR id=$2) RETURNING body->>'deliveryId' AS delivery_id",
      [uid, id ?? null],
    )
    const deliveryIds = [...new Set(result.rows.map((r) => r.delivery_id).filter(Boolean))]
    if (deliveryIds.length) {
      const acked = await db.query(
        `UPDATE task_deliveries
         SET body=jsonb_set(jsonb_set(body,'{status}','"acknowledged"'),'{acknowledgedAt}',to_jsonb($3::bigint))
         WHERE id=ANY($1::text[]) AND recipient_id=$2 AND status<>'acknowledged'
         RETURNING task_id`,
        [deliveryIds, uid, now()],
      )
      for (const row of acked.rows) {
        const task = await get('task', row.task_id)
        if (task?.host) signal(task.host)
      }
    }
    if (result.rowCount) signal(uid)
    return
  }
  for (const n of all('notice').filter((n) => n.uid === uid && !n.read && (!id || id === n.id))) {
    await put('notice', { ...n, read: true })
    if (n.deliveryId) {
      const delivery = await get('task_delivery', n.deliveryId)
      if (delivery && delivery.status !== 'acknowledged') {
        await put('task_delivery', { ...delivery, status: 'acknowledged', acknowledgedAt: now() })
        const task = await get('task', delivery.taskId)
        if (task?.host) signal(task.host)
      }
    }
  }
}
export async function meetingsInState(status) {
  if (!pg) return all('meeting').filter((m) => m.status === status)
  const result = await db.query(
    "SELECT id,status,host_id AS host,body->>'chair' AS chair,body->'roleRev' AS \"roleRev\" FROM meetings WHERE status=$1",
    [status],
  )
  return result.rows
}
export async function* liveMeetings() {
  for (const row of await meetingsInState('live')) {
    const m = pg ? await get('meeting', row.id) : row
    if (m?.status === 'live') yield m
  }
}
export async function expiredMeetings() {
  if (!pg) return all('meeting')
  const result = await db.query(
    "SELECT id,(body->>'expires')::bigint AS expires FROM meetings WHERE status <> 'processing' AND body->>'purged' IS NULL AND (body->>'expires')::bigint <= $1",
    [now()],
  )
  return result.rows
}
export async function meeting(mid, uid, host = false) {
  const m = await get('meeting', mid)
  check(m && (host ? m.host === uid : member(m, uid)), '无权访问或会议不存在', 404)
  return m
}
export const visibleTasks = async (uid) =>
  (pg ? await pg.userTasks(uid) : all('task')).filter(
    (t) => t.host === uid || t.owner === uid || t.collaborators?.includes(uid) || t.members?.includes(uid),
  )
export const people = async () => (await all('user')).map(({ pw, ...u }) => u)
export async function update(m, rev = true, notifyMembers = true) {
  if (rev) m.rev++
  m.updated = now()
  return await put('meeting', m, notifyMembers)
}
export function requireRev(m, rev) {
  check(m.rev === rev, '内容已被更新，请刷新后再操作', 409)
}
export async function userToken(uid, kind = 'web') {
  return atomic(async () => {
    const user = await get('user', uid)
    check(user && !user.disabled, '账号已停用', 401)
    const token = secret()
    if (kind === 'agent') await db.prepare("DELETE FROM sessions WHERE uid=? AND kind='agent'").run(uid)
    await db
      .prepare('INSERT INTO sessions VALUES(?,?,?,?)')
      .run(hash(token), uid, now() + 86400000 * (kind === 'agent' ? 90 : 7), kind)
    return token
  })
}
