import { WebhookReceiver, ParticipantInfo_State } from 'livekit-server-sdk'
import { cfg } from './config.js'
import { db, atomic, check, now } from './db.js'

if (!cfg.serverMode)
  db.exec(`CREATE TABLE IF NOT EXISTS attendance_sessions(
 meeting_id TEXT,sid TEXT,subject_id TEXT,joined_ms INTEGER,last_seen_ms INTEGER,
 left_ms INTEGER,joined_event TEXT,left_event TEXT,PRIMARY KEY(meeting_id,sid))`)

const joined = (p) => Number(p.joinedAtMs) || Number(p.joinedAt) * 1000 || null

// Polling supplies last seen, never a fabricated departure. Signed callbacks may arrive out of order.
async function write(mid, p, enter, seen, exit, joinId, leaveId) {
  if (!mid || !p?.sid || !p.identity || p.identity.startsWith('rec-') || Number(p.kind || 0) !== 0) return
  await db
    .prepare(
      `INSERT INTO attendance_sessions
    (meeting_id,sid,subject_id,joined_ms,last_seen_ms,left_ms,joined_event,left_event)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(meeting_id,sid) DO UPDATE SET
      joined_ms=coalesce(attendance_sessions.joined_ms,excluded.joined_ms),
      joined_event=coalesce(attendance_sessions.joined_event,excluded.joined_event),
      left_ms=coalesce(attendance_sessions.left_ms,excluded.left_ms),
      left_event=coalesce(attendance_sessions.left_event,excluded.left_event),
      last_seen_ms=CASE WHEN attendance_sessions.last_seen_ms IS NULL OR excluded.last_seen_ms>attendance_sessions.last_seen_ms
        THEN excluded.last_seen_ms ELSE attendance_sessions.last_seen_ms END
    WHERE attendance_sessions.subject_id=excluded.subject_id`,
    )
    .run(mid, p.sid, p.identity, enter, seen, exit, joinId, leaveId)
}
export async function sampleAttendance(mid, participants, at = now()) {
  const online = participants.filter(
    (p) => p.state === ParticipantInfo_State.ACTIVE && !p.identity.startsWith('rec-'),
  )
  if (!online.length) return
  await atomic(async () => {
    for (const p of online) await write(mid, p, joined(p) || at, at, null, null, null)
  })
}
export async function receiveAttendance(req, res) {
  let event
  try {
    event = await new WebhookReceiver(cfg.key, cfg.secret).receive(req.body, req.get('Authorization'))
  } catch {
    check(false, '无效的媒体事件签名', 401)
  }
  const { room, participant: p, id, createdAt } = event
  const start = event.event === 'participant_joined'
  if ((start || event.event === 'participant_left') && id && room?.name && p && Number(createdAt) > 0) {
    const at = Number(createdAt) * 1000
    // Skip foreign rooms. A delayed callback must not resurrect expired connection records.
    await atomic(async () => {
      const m = await db
        .prepare("SELECT id FROM meetings WHERE id=? AND body->>'purged' IS NULL")
        .get(room.name)
      if (m)
        await write(
          room.name,
          p,
          joined(p) || (start ? at : null),
          null,
          start ? null : Math.max(at, joined(p) || 0),
          start ? id : null,
          start ? null : id,
        )
    })
  }
  res.sendStatus(204)
}

export function aggregateAttendance(rows, start, end) {
  const groups = new Map()
  let incomplete = 0,
    guests = 0
  for (const r of rows) {
    if (r.subject_id.startsWith('rec-')) continue
    if (r.subject_id.startsWith('guest-')) {
      guests++
      continue
    }
    const from = Math.max(start, Number(r.joined_ms))
    const until = Math.min(end, Number(r.left_ms || r.last_seen_ms))
    if (!r.joined_ms || !r.left_ms || until < from) incomplete++
    if (!r.joined_ms || until < from) continue
    if (!groups.has(r.subject_id)) groups.set(r.subject_id, [])
    groups.get(r.subject_id).push([from, until])
  }
  const members = []
  for (const [uid, intervals] of groups) {
    let through = start,
      ms = 0
    for (const [a, b] of intervals.sort((a, b) => a[0] - b[0])) {
      ms += Math.max(0, b - Math.max(through, a))
      through = Math.max(b, through)
    }
    members.push({ uid, ms })
  }
  return { members, ms: members.reduce((a, b) => a + b.ms, 0), guestConnections: guests, incomplete }
}
export async function attendance(m) {
  if (!m.started || !m.ended || m.purged) return
  const rows = await db.prepare('SELECT * FROM attendance_sessions WHERE meeting_id=?').all(m.id)
  if (rows.length) return aggregateAttendance(rows, m.started, m.ended)
}
