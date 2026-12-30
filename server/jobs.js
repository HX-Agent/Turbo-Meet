import { cloudSegment } from './cloud-audio.ts'
import { pruneCalls, measured } from './models.ts'
import { keepEffort, runReports } from './reports.js'
import { createHmac } from 'node:crypto'
import { signalManagers, chair, canReview } from './roles.js'
import { cfg, media } from './config.ts'
import fs from 'node:fs'
import path from 'node:path'
import {
  db,
  now,
  put,
  all,
  get,
  drop,
  people,
  update,
  atomic,
  emit,
  notice,
  audit,
  signal,
  enqueue,
  expiredMeetings,
  meetingHistory,
} from './db.js'
import { prior, taskChange } from './domain.js'
import { day, plus, analyze } from './extract.ts'
import { currentSpeakerReview } from './speaker-review.ts'
import { transcribe } from './audio.ts'
import { buildStructuredSummary } from './structured-summary.ts'
import { observe, stopAgent } from './agent.ts'
import { connected, exchangeTask, externalTask } from './task-port.ts'

async function office(t, write, jobId) {
  if (write) {
    for (const uid of [t.owner, ...(t.collaborators || [])]) {
      const user = await get('user', uid)
      if (!user || user.disabled)
        throw Object.assign(Error('工单涉及已停用或不可用的人员'), { permanent: true })
    }
  }
  const info = await exchangeTask(cfg, t, write, jobId)
  await atomic(async () => {
    const cur = await get('task', t.id)
    if (
      !cur ||
      cur.history.length !== t.history.length ||
      !connected(cfg, cur) ||
      cur.delivery.key !== t.delivery.key
    )
      return
    cur.delivery.revision = info.revision
    cur.external_id = info.external_id
    cur.sync = 'ok'
    cur.synced = now()
    if (info.url) cur.url = info.url
    if (write)
      await audit(
        t.mid,
        'office',
        '外部任务写入确认',
        t.delivery.label + ' · ' + t.id + ' · v' + info.revision,
      )
    if (cur.status !== info.status || (info.due && info.due !== cur.due))
      await taskChange(
        cur,
        'office',
        info.status === 'cancelled' ? { status: info.status, note: info.note } : info,
        true,
      )
    else await put('task', cur)
  })
}
async function transcribeRange(m, track, from, to) {
  if (m.modelPlan?.audio) return cloudSegment(m, track, from, to)
  return measured(
    { kind: 'asr', id: 'local', model: 'Paraformer' },
    m.status === 'live' ? '实时转写' : '会后转写',
    () => transcribe(track, from, to),
    Math.round((to - from) * 1000),
  )
}
async function caption(m, payload) {
  const track = m.media.find((t) => t.id === payload.track.id)
  if (!track || m.audioPaused || (track.transcribedTo || 0) >= payload.to) return
  const rows = await transcribeRange(m, track, track.transcribedTo || 0, payload.to)
  await atomic(async () => {
    const current = await get('meeting', m.id)
    if (
      !['live', 'processing'].includes(current?.status) ||
      current.modelPlan?.audio?.ref !== m.modelPlan?.audio?.ref
    )
      return
    const active = current.media.find((t) => t.id === track.id)
    if (!active || active.transcribedTo !== track.transcribedTo) return
    if (track.transcribedTo == null) current.rows = current.rows.filter((r) => r.track !== track.id)
    active.transcribedTo = payload.to
    current.rows.push(...rows)
    await update(current, false, false)
    if (rows.length && current.status === 'live') {
      observe(current)
      signalManagers(current)
    }
  })
}
async function perform(job) {
  const { type, mid, id: key } = job,
    payload = JSON.parse(job.payload)
  if (type === 'webhook') {
    const body = JSON.stringify({ event_id: key, ...payload })
    const signature = createHmac('sha256', cfg.hookKey).update(body).digest('hex')
    const r = await fetch(cfg.hook, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-AMeet-Signature': signature,
        'Idempotency-Key': key,
      },
      body,
      signal: AbortSignal.timeout(12000),
      redirect: 'error',
    })
    if (!r.ok) throw Error('事件接收方返回 ' + r.status)
    return
  }
  if (type === 'write' || type === 'sync') {
    const task = await get('task', payload.task)
    if (!task || !externalTask(task) || (payload.revision && task.history.length !== payload.revision)) return
    if (payload.connection && task.delivery?.key !== payload.connection) return
    if (type === 'sync' && (!task.external_id || task.sync === 'pending')) return
    await office(task, type === 'write', key)
    return
  }
  const m = await get('meeting', mid)
  if (!m) return
  if (type === 'caption') {
    if (m.status !== 'live') return
    return caption(m, payload)
  }
  if (type !== 'analysis' || m.rev !== payload.rev || m.status !== 'processing') return
  stopAgent(mid)
  for (const track of m.media) {
    const end = Math.max(0, (fs.statSync(path.join(media, track.id + '.wav')).size - 44) / 32000)
    while ((track.transcribedTo || 0) < end) {
      const from = track.transcribedTo || 0
      const to = m.modelPlan?.audio ? Math.min(end, from + 25) : end
      const tail = await transcribeRange(m, track, from, to)
      if (track.transcribedTo == null) m.rows = m.rows.filter((r) => r.track !== track.id)
      m.rows.push(...tail)
      track.transcribedTo = to
      const current = await get('meeting', mid)
      if (current.rev !== m.rev || current.status !== 'processing') return
      current.media = m.media
      current.rows = m.rows
      await update(current, false)
    }
  }
  const rows = m.rows
  rows.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
  const directory = await people()
  const users = directory.filter((u) => u.id === m.host || m.participants.includes(u.id))
  const result = rows.length
    ? await analyze(m, users, await prior(m), rows, {}, directory)
    : { items: [], summary: '', engine: '手工整理' }
  result.structuredSummary = buildStructuredSummary(
    result.summary,
    result.items,
    m.rev + 1,
    now(),
    result.engine,
  )
  await atomic(async () => {
    const current = await get('meeting', mid)
    if (current.rev !== m.rev) return
    Object.assign(current, result, { rows, status: 'review', error: null, audioPaused: false })
    if (current.speakerReview) current.speakerReview = currentSpeakerReview(current)
    await update(current)
    await audit(mid, 'system', '生成纪要草稿', result.engine)
    await notice(m.host, mid, '待你审核 · ' + m.title)
    if (chair(current) !== current.host && canReview(current, chair(current)))
      await notice(chair(current), mid, '待你审核 · ' + current.title)
    await emit(mid, 'meeting.draft_ready')
  })
}
export async function tick(channel) {
  const job = await atomic(async () => {
    // atomic serializes claims (PG transaction lock / SQLite BEGIN IMMEDIATE).
    // Only the claim holds the lock. Never await a model inside the transaction.
    const mediaFilter = {
      caption: "= 'caption'",
      analysis: "= 'analysis'",
      media: "IN ('caption','analysis')",
    }[channel]
    const filter = mediaFilter
      ? mediaFilter +
        " AND NOT EXISTS (SELECT 1 FROM jobs active WHERE active.mid=jobs.mid AND active.type IN ('caption','analysis') AND active.state='running')"
      : "NOT IN ('caption','analysis')"
    const j = await db
      .prepare(
        "SELECT * FROM jobs WHERE state='waiting' AND due<=? AND type " +
          filter +
          (cfg.serverMode
            ? ' ORDER BY due,seq LIMIT 1 FOR UPDATE SKIP LOCKED'
            : ' ORDER BY due,rowid LIMIT 1'),
      )
      .get(now())
    if (j && cfg.serverMode) j.payload = JSON.stringify(j.payload)
    if (j) await db.prepare("UPDATE jobs SET state='running' WHERE id=?").run(j.id)
    return j
  })
  if (!job) return false
  try {
    await perform(job)
    await db.prepare('DELETE FROM jobs WHERE id=?').run(job.id)
  } catch (e) {
    const msg = /^(办公系统|事件接收方|工单|缺少|模型|无法读取)/.test(e.message)
      ? e.message
      : '处理失败，请检查模型、文件或服务连接'
    const attempt = job.attempt + 1
    const state =
      e.permanent || attempt >= 5 || ['analysis', 'caption'].includes(job.type) ? 'failed' : 'waiting'
    // Publish a failed job and its pause flag together before another claim can run.
    await atomic(async () => {
      await db
        .prepare('UPDATE jobs SET state=?,attempt=?,due=?,error=? WHERE id=?')
        .run(state, attempt, now() + 3000 * 3 ** attempt, msg, job.id)
      if (job.type !== 'caption' && job.type !== 'analysis') return
      const m = await get('meeting', job.mid)
      if (m?.status === 'live' && job.type === 'caption' && m.modelPlan?.audio) {
        m.audioPaused = true
        await update(m, false)
      }
      if (m?.status === 'processing' && job.type === 'analysis' && m.rev === JSON.parse(job.payload).rev) {
        m.status = 'failed'
        m.error = msg
        await update(m)
        await notice(m.host, m.id, '纪要生成失败 · ' + m.title)
      }
    })
    if (['write', 'sync'].includes(job.type)) {
      const payload = JSON.parse(job.payload)
      await atomic(async () => {
        const t = await get('task', payload.task)
        if (
          !t ||
          (payload.revision && t.history.length !== payload.revision) ||
          (job.type === 'sync' && t.sync === 'pending')
        )
          return
        t.sync = 'failed'
        await put('task', t)
        if (state === 'failed') await audit(t.mid, 'office', '外部任务同步暂停', t.id + ' · ' + msg)
      })
    }
  }
  if (job.type !== 'caption') {
    const m = await get('meeting', job.mid)
    if (m) signal(m.host)
  }
  return true
}
// One local notification per owner, deadline and stage, independent of task revision.
export async function remindTasks(today = day()) {
  const tomorrow = plus(today, 1)
  const stage = (t) =>
    !t.due || t.due > tomorrow || ['done', 'cancelled'].includes(t.status)
      ? ''
      : t.due < today
        ? '已逾期'
        : t.due === today
          ? '今天到期'
          : '明天到期'
  const key = (t) => [t.owner, t.due, stage(t)].join('|')
  const rows = cfg.serverMode
    ? (
        await db.query(
          "SELECT body FROM tasks WHERE status NOT IN ('done','cancelled') AND body->>'due' <= $1",
          [tomorrow],
        )
      ).rows.map((r) => r.body)
    : all('task')
  for (const row of rows) {
    if (externalTask(row) || !stage(row) || row.reminder === key(row)) continue
    await atomic(async () => {
      const t = await get('task', row.id)
      if (!t || externalTask(t) || !stage(t) || t.reminder === key(t)) return
      if ((await get('user', t.owner))?.disabled) return
      t.reminder = key(t)
      await notice(t.owner, t.mid, stage(t) + ' · ' + t.title, t.id)
      await put('task', t)
    })
  }
}
export async function sweep() {
  await db.prepare('DELETE FROM sessions WHERE expires<?').run(now())
  for (const row of await expiredMeetings()) {
    if (row.expires && row.expires <= now() && !row.purged && row.status !== 'processing') {
      const files = await atomic(async () => {
        const m = await get('meeting', row.id)
        if (!m?.expires || m.expires > now() || m.purged || m.status === 'processing') return []
        const files = m.media
        m.media = []
        m.rows = []
        delete m.speakerReview
        m.context = {}
        await keepEffort(m)
        m.purged = now()
        await db.prepare('DELETE FROM attendance_sessions WHERE meeting_id=?').run(m.id)
        for (const v of await meetingHistory('version', m.id)) await drop('version', v.id)
        for (const item of m.items) {
          if (item.refs.length) item.expiredEvidenceCount = item.refs.length
          item.refs = []
        }
        await db.prepare("DELETE FROM jobs WHERE mid=? AND type IN ('caption','analysis')").run(m.id)
        await update(m)
        await audit(m.id, 'system', '到期清除原文、录音及旧草稿')
        return files
      })
      for (const f of files) fs.rmSync(path.join(media, f.id + '.wav'), { force: true })
    }
  }
  await pruneCalls()
  await remindTasks()
  await runReports().catch((e) => console.warn('报告归档延后', e.code || e.name))
  if (cfg.taskApi)
    for (const t of await all('task')) {
      if (
        connected(cfg, t) &&
        t.external_id &&
        t.sync === 'ok' &&
        !['done', 'cancelled'].includes(t.status) &&
        t.synced < now() - 300000
      )
        await enqueue(
          t.mid,
          'sync',
          { task: t.id, revision: t.history.length, connection: t.delivery.key },
          'sync-' + t.id,
        )
    }
}
let draining = false
export function pauseJobs() {
  draining = true
}
export async function startJobs() {
  await db.prepare("UPDATE jobs SET state='waiting' WHERE state='running'").run()
  await sweep()
  setInterval(() => sweep().catch((e) => console.warn('清理延后', e.code)), 60000).unref()
  // Two live meetings can make progress even when one provider is slow.
  for (const channel of ['caption', 'caption', 'analysis', 'office']) {
    const next = async () => {
      if (draining) return
      let busy = false
      try {
        busy = await tick(channel)
      } catch (e) {
        console.error('任务队列异常', e.name)
      }
      setTimeout(next, busy ? 5 : 600).unref()
    }
    next()
  }
}
