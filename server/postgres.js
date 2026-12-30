import { AsyncLocalStorage } from 'node:async_hooks'
import { Pool } from 'pg'
import { credential } from './config.ts'

const pool = new Pool({
  password: credential('PGPASSWORD'),
  max: 8,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 15000,
})
pool.on('error', (e) => console.warn('数据库连接中断', e.code))
const context = new AsyncLocalStorage()
const version = Symbol('database generation')
const tables = {
  user: 'users',
  meeting: 'meetings',
  notice: 'notices',
  task: 'tasks',
  version: 'versions',
  audit: 'audit_log',
  request: 'requests',
  meta: 'metadata',
  followup: 'followups',
  task_proposal: 'task_change_proposals',
  task_delivery: 'task_deliveries',
}
function table(kind) {
  if (!Object.hasOwn(tables, kind)) throw Error('未知实体类型')
  return tables[kind]
}
function sql(text, params = []) {
  const tx = context.getStore()
  return (tx?.active ? tx.client : pool).query(text, params)
}
// Only short read-modify-write operations enter this single-writer section.
// The lock is transaction-scoped, including for first-admin and idempotency checks.
export async function transaction(fn) {
  if (context.getStore()?.active) return fn()
  const client = await pool.connect()
  const tx = { client, active: true }
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='8s'")
    await client.query('SELECT pg_advisory_xact_lock(386017)')
    const result = await context.run(tx, fn)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    tx.active = false
    client.release()
  }
}
export const db = {
  query: sql,
  close: () => pool.end(),
  prepare(query) {
    let index = 0
    const statement = query.replaceAll('?', () => '$' + ++index)
    const rows = async (...params) => (await sql(statement, params)).rows
    return {
      run: (...params) => sql(statement, params),
      get: async (...args) => (await rows(...args))[0],
      all: rows,
    }
  },
}
export async function read(kind, id, one = false) {
  const target = kind === 'meeting' ? 'meeting_documents' : table(kind)
  const guarded = kind === 'meeting' || kind === 'task'
  const result = await sql(
    'SELECT body' +
      (guarded ? ',generation' : '') +
      ' FROM ' +
      target +
      (one ? ' WHERE id=$1' : ' ORDER BY seq DESC'),
    one ? [id] : [],
  )
  const docs = result.rows.map(({ body, generation }) => {
    if (guarded) body[version] = generation
    return body
  })
  return one ? docs[0] : docs
}
export async function remove(kind, id) {
  return sql('DELETE FROM ' + table(kind) + ' WHERE id=$1', [id])
}
export async function userTasks(uid) {
  const { rows } = await sql(
    `SELECT body,generation FROM tasks WHERE owner_id=$1 OR body->>'host'=$1
 OR body->'collaborators' ? $1 OR body->'members' ? $1 ORDER BY seq DESC`,
    [uid],
  )
  return rows.map(({ body, generation }) => {
    body[version] = generation
    return body
  })
}

export async function listDocuments(uid, { q, project_id, person }) {
  // A transcript match is a boolean, never a snippet from a private draft.
  const { rows } = await sql(
    `SELECT (m.body-'context'-'guest'-'blocked'-'speakerReview'-'attendanceFacts') AS meta,
  CASE WHEN m.host_id=$1 THEN coalesce(d.content,p.content)
       WHEN m.status='published' THEN p.content END AS content,
  CASE WHEN $2::text<>'' AND (m.host_id=$1 OR m.status='published') THEN EXISTS(
   SELECT 1 FROM segments s WHERE s.meeting_id=m.id
   AND strpos(lower(s.body->>'text'),lower($2))>0) ELSE false END AS matched
 FROM meeting_members mm JOIN meetings m ON m.id=mm.meeting_id
 LEFT JOIN meeting_drafts d ON d.meeting_id=m.id
 LEFT JOIN minutes p ON p.meeting_id=m.id
 WHERE mm.user_id=$1 AND ($3::text='' OR m.project_id=$3)
 AND ($4::text='' OR EXISTS(SELECT 1 FROM meeting_members p2 WHERE p2.meeting_id=m.id AND p2.user_id=$4))
 ORDER BY m.scheduled_ms DESC,m.seq DESC`,
    [uid, q || '', project_id || '', person || ''],
  )
  return rows.map(({ meta, content, matched }) => ({
    ...meta,
    items: content?.items || [],
    summary: content?.summary || '',
    rows: [],
    matched,
  }))
}
export async function attendanceDocuments(uid) {
  const { rows } = await sql(
    `SELECT m.body, COALESCE((SELECT jsonb_agg(t.body ORDER BY t.ordinal) FROM tracks t WHERE t.meeting_id=m.id), '[]') AS media
 FROM meeting_members mm JOIN meetings m ON m.id=mm.meeting_id
 WHERE mm.user_id=$1 AND NOT mm.blocked AND (m.host_id=$1 OR m.status='published')`,
    [uid],
  )
  return rows.map(({ body, media }) => ({ ...body, media }))
}
export async function save(kind, value) {
  return transaction(async () => {
    const target = table(kind)
    if (kind === 'audit') return sql('INSERT INTO audit_log(id,body) VALUES($1,$2)', [value.id, value])
    const meeting = kind === 'meeting'
    const guarded = meeting || kind === 'task'
    let body = value
    if (meeting) {
      const { rows, media, items, summary, ...core } = value
      body = core
      await sql('INSERT INTO projects VALUES($1) ON CONFLICT DO NOTHING', [value.project_id])
    }
    const result = await sql(
      'INSERT INTO ' +
        target +
        ' AS t(id,body) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET body=excluded.body' +
        (guarded ? ',generation=t.generation+1 WHERE t.generation=$3 RETURNING generation' : ''),
      guarded ? [value.id, body, value[version] ?? null] : [value.id, body],
    )
    if (guarded) {
      if (!result.rowCount) throw Object.assign(Error('记录已更新，请刷新重试'), { status: 409 })
      value[version] = result.rows[0].generation
    }
    if (meeting) await saveMeeting(value)
    if (kind === 'task')
      await sql(
        'INSERT INTO task_events SELECT $1,n,x FROM jsonb_array_elements($2) WITH ORDINALITY a(x,n) ON CONFLICT DO NOTHING',
        [value.id, JSON.stringify(value.history)],
      )
  })
}
async function saveMeeting(m) {
  const mid = m.id
  const participants = [m.host, ...m.participants]
  await sql(
    `INSERT INTO meeting_members
 SELECT $1,u,CASE WHEN u=$3 THEN 'host' ELSE 'member' END,$4::jsonb->>u,u=ANY($5::text[])
 FROM unnest($2::text[]) u ON CONFLICT(meeting_id,user_id) DO UPDATE SET role=excluded.role,rsvp=excluded.rsvp,blocked=excluded.blocked`,
    [mid, participants, m.chair || m.host, m.rsvp, m.blocked],
  )
  await sql('DELETE FROM meeting_members WHERE meeting_id=$1 AND NOT (user_id=ANY($2))', [mid, participants])
  if (m.guest && ['scheduled', 'live'].includes(m.status))
    await sql(
      'INSERT INTO invitations VALUES($1,$2,$3) ON CONFLICT(meeting_id) DO UPDATE SET token_hash=excluded.token_hash,expires_ms=excluded.expires_ms',
      [mid, m.guest.hash, m.guest.expires],
    )
  else await sql('DELETE FROM invitations WHERE meeting_id=$1', [mid])
  for (const [name, records] of [
    ['tracks', m.media],
    ['segments', m.rows],
  ]) {
    const payload = JSON.stringify(records)
    await sql(
      `INSERT INTO ${name} AS t(meeting_id,id,ordinal,body)
  SELECT $1,x->>'id',n,x FROM jsonb_array_elements($2) WITH ORDINALITY a(x,n)
  ON CONFLICT(meeting_id,id) DO UPDATE SET ordinal=excluded.ordinal,body=excluded.body
  WHERE t.body IS DISTINCT FROM excluded.body OR t.ordinal<>excluded.ordinal`,
      [mid, payload],
    )
    await sql('DELETE FROM ' + name + ' WHERE meeting_id=$1 AND NOT (id=ANY($2::text[]))', [
      mid,
      records.map((r) => r.id),
    ])
  }
  const published = m.status === 'published'
  if (published) await sql('DELETE FROM meeting_drafts WHERE meeting_id=$1', [mid])
  if (published || m.status === 'review' || m.items.length || m.summary) {
    await sql(
      'INSERT INTO ' +
        (published ? 'minutes' : 'meeting_drafts') +
        ' VALUES($1,$2,$3) ON CONFLICT(meeting_id) DO UPDATE SET content=excluded.content,revision=excluded.revision',
      [mid, m.rev, { summary: m.summary, items: m.items }],
    )
  }
  if (published) {
    await sql('DELETE FROM item_evidence WHERE meeting_id=$1', [mid])
    await sql('DELETE FROM minute_items WHERE meeting_id=$1', [mid])
    const items = JSON.stringify(m.items.filter((i) => i.state === 'include'))
    await sql("INSERT INTO minute_items SELECT $1,i->>'id',i FROM jsonb_array_elements($2) i", [mid, items])
    await sql(
      "INSERT INTO item_evidence SELECT $1,i->>'id',r,n FROM jsonb_array_elements($2) i CROSS JOIN LATERAL jsonb_array_elements_text(i->'refs') WITH ORDINALITY a(r,n)",
      [mid, items],
    )
  }
}
