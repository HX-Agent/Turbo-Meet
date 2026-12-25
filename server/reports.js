import { z } from 'zod'
import { cfg } from './config.ts'
import { db, atomic, check, id, now, meeting, audit, update, requireRev, signal } from './db.js'
import { day, isDate, plus } from './extract.ts'
import { projectIndex } from './issues.js'
import { aggregateAttendance } from './attendance.js'

if (!cfg.serverMode)
  db.exec(`CREATE TABLE IF NOT EXISTS meeting_effort (
 meeting_id text PRIMARY KEY,
 totals text NOT NULL
);
CREATE TABLE IF NOT EXISTS report_snapshots (
 id text PRIMARY KEY,
 owner_id text NOT NULL,
 project_id text NOT NULL,
 period text NOT NULL CHECK(period IN ('week','month','quarter')),
 from_day text NOT NULL,
 created_ms bigint NOT NULL,
 slot text NOT NULL,
 body text NOT NULL,
 UNIQUE(owner_id,project_id,period,from_day,slot)
);
CREATE INDEX IF NOT EXISTS reports_by_owner ON report_snapshots(owner_id,project_id,created_ms DESC);
CREATE TABLE IF NOT EXISTS report_subscriptions (
 owner_id text NOT NULL,
 project_id text NOT NULL,
 period text NOT NULL CHECK(period IN ('week','month','quarter')),
 next_day text NOT NULL,
 PRIMARY KEY(owner_id,project_id,period)
);
CREATE INDEX IF NOT EXISTS scheduled_reports ON report_subscriptions(next_day);
`)
const patterns = [
  ['经营管理', /经营|经营分析|董事会|营收|年度预算/],
  ['部门例会', /周会|周例会|部门例会|月例会|早会|晨会|例行同步/],
  ['质量分析', /质量|缺陷|客诉|不良率|故障|事故复盘/],
  ['生产运营', /排产|产线|生产|供应链|设备排程|试验窗口|交期/],
  ['项目推进', /项目|进度|里程碑|交付|验收|迭代|需求评审/],
  ['专项协调', /专项|协调|评审|方案|资源分配|联调/],
]
export const categories = [...patterns.map(([label]) => label), '未分类']
export function classify(m) {
  if (categories.includes(m.reportCategory)) return m.reportCategory
  const choose = (text) => patterns.find(([, re]) => re.test(text))?.[0]
  return (
    choose(m.title) ||
    choose(
      m.items
        .filter((i) => i.state === 'include' && ['purpose', 'topic'].includes(i.kind))
        .map((i) => i.title)
        .join(' '),
    ) ||
    choose(m.summary || '') ||
    '未分类'
  )
}
const period = z.enum(['week', 'month', 'quarter'])
const project = z.string().trim().min(1).max(120)
const date = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine(isDate)
  .refine((s) => s >= '2000-01-01' && s <= '2100-12-31')
const selection = z.object({ project, period, date })
const midnight = (s) => Date.parse(s + 'T00:00:00+08:00')
const decode = (v) => (typeof v === 'string' ? JSON.parse(v) : v)

// All boundaries use UTC+8 calendar days, with a Monday week and an exclusive end.
export function dates(kind, anchor) {
  if (kind === 'week') {
    const start = plus(anchor, -((new Date(anchor).getUTCDay() + 6) % 7))
    return { start, previous: plus(start, -7), next: plus(start, 7) }
  }
  const size = kind === 'quarter' ? 3 : 1
  const month = Math.floor((Number(anchor.slice(5, 7)) - 1) / size) * size
  const first = (n) => new Date(Date.UTC(+anchor.slice(0, 4), month + n * size, 1)).toISOString().slice(0, 10)
  return { start: first(0), previous: first(-1), next: first(1) }
}

// Keep only duration sums per local day and a single deduplicated headcount.
// Session IDs, guest identities and individual durations never enter a report.
export function effort(rows, start, end) {
  if (!rows.length || !start || !end || end <= start) return null
  const full = aggregateAttendance(rows, start, end)
  if (!full.members.length) return null
  const daily = {}
  for (let date = day(start); midnight(date) < end; date = plus(date, 1)) {
    const lo = Math.max(start, midnight(date)),
      hi = Math.min(end, midnight(plus(date, 1)))
    daily[date] = aggregateAttendance(rows, lo, hi).ms
  }
  return { daily, people: full.members.length, incomplete: full.incomplete > 0 }
}
export async function keepEffort(m) {
  if (!m.started || !m.ended) return
  const rows = await db.prepare('SELECT * FROM attendance_sessions WHERE meeting_id=?').all(m.id)
  const totals = effort(rows, m.started, m.ended)
  if (totals)
    await db
      .prepare('INSERT INTO meeting_effort(meeting_id,totals) VALUES(?,?) ON CONFLICT DO NOTHING')
      .run(m.id, JSON.stringify(totals))
}
async function readEffort(docs, actor, lo, hi) {
  const source = docs.filter((m) => m.host === actor && m.started < hi && m.ended > lo)
  const out = new Map()
  const grouped = new Map()
  if (!source.length) return out
  const ids = source.map((m) => m.id)
  for (let n = 0; n < ids.length; n += 300) {
    const keys = ids.slice(n, n + 300)
    const where = ' WHERE meeting_id IN (' + keys.map(() => '?').join(',') + ')'
    for (const row of await db.prepare('SELECT meeting_id,totals FROM meeting_effort' + where).all(...keys))
      out.set(row.meeting_id, decode(row.totals))
    for (const row of await db
      .prepare('SELECT meeting_id,subject_id,joined_ms,left_ms,last_seen_ms FROM attendance_sessions' + where)
      .all(...keys)) {
      if (!grouped.has(row.meeting_id)) grouped.set(row.meeting_id, [])
      grouped.get(row.meeting_id).push(row)
    }
  }
  for (const m of source)
    if (!out.has(m.id)) out.set(m.id, effort(grouped.get(m.id) || [], m.started, m.ended))
  return out
}

// Only suggest a cadence after three consecutive visible meetings of the same name and category.
// Store the supporting IDs so removing access also hides a saved inference.
function cadenceIndex(meetings) {
  const groups = new Map(),
    out = new Map()
  for (const m of meetings) {
    const key = JSON.stringify([classify(m), m.title.trim().replace(/\s+/g, ' ').toLowerCase()])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ mid: m.id, begin: m.started || m.start })
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.begin - b.begin)
    for (let n = 2; n < list.length; n++) {
      const [a, b, c] = list.slice(n - 2, n + 1)
      const days = [a, b, c].map((r) => day(r.begin))
      const gap = (i) => (midnight(days[i]) - midnight(days[i - 1])) / 86400000
      const month = (i) => Number(days[i].slice(0, 4)) * 12 + Number(days[i].slice(5, 7))
      const weekly = [1, 2].every((i) => Math.abs(gap(i) - 7) <= 1)
      const monthly = [1, 2].every((i) => month(i) - month(i - 1) === 1 && Math.abs(gap(i) - 30) <= 4)
      if (weekly || monthly)
        out.set(c.mid, { label: weekly ? '疑似每周召开' : '疑似每月召开', prior: [a, b] })
    }
  }
  return out
}
export function summarize(rows) {
  const starts = rows.filter((r) => r.starts)
  const duration = rows.filter((r) => r.duration !== null)
  const known = rows.filter((r) => r.ms !== null)
  const timedStarts = starts.filter((r) => r.fullDuration != null)
  const attending = starts.filter((r) => r.people != null)
  const items = starts.flatMap((r) => r.items)
  const tasks = items.filter((i) => i.kind === 'task')
  const active = tasks.filter((i) => i.status && i.status !== 'cancelled')
  const questions = items.filter((i) => i.kind === 'question')
  return {
    count: starts.length,
    carried: rows.length - starts.length,
    duration: duration.length ? duration.reduce((s, r) => s + r.duration, 0) : null,
    timed: duration.length,
    avgDuration: timedStarts.length
      ? timedStarts.reduce((sum, r) => sum + r.fullDuration, 0) / timedStarts.length
      : null,
    avgPeople: attending.length ? attending.reduce((sum, r) => sum + r.people, 0) / attending.length : null,
    personMs: known.length ? known.reduce((s, r) => s + r.ms, 0) : null,
    covered: known.length,
    incomplete: known.filter((r) => r.incomplete).length,
    people: known.some((r) => r.starts) ? known.reduce((s, r) => s + (r.starts ? r.people : 0), 0) : null,
    decisions: items.filter((i) => i.kind === 'decision' && i.signed).length,
    pending: items.filter((i) => i.kind === 'decision' && !i.signed).length,
    tasks: active.length,
    done: active.filter((i) => i.status === 'done').length,
    late: active.filter((i) => i.late).length,
    cancelled: tasks.filter((i) => i.status === 'cancelled').length,
    unavailable: tasks.filter((i) => !i.status).length,
    questions: questions.length,
    closed: questions.filter((i) => i.closed).length,
    recurring: questions.filter((i) => !i.closed && i.meetings > 1).length,
  }
}
function group(rows) {
  return {
    total: summarize(rows),
    categories: Object.fromEntries(
      categories.flatMap((c) => {
        const list = rows.filter((r) => r.category === c)
        return list.length ? [[c, summarize(list)]] : []
      }),
    ),
  }
}
// Count outcomes in their original meeting, not again when another meeting edits a task.
// A live meeting crossing a boundary contributes time to each side but starts only once.
async function build(index, actor, selection, asOf) {
  const { period, project, date } = selection
  const { start, previous, next } = dates(period, date)
  const { meetings, tasks, issues } = index
  const byQuestion = new Map(issues.map((i) => [JSON.stringify([i.mid, i.item]), i]))
  const sources = new Set(),
    taskIds = new Set()
  const cadence = cadenceIndex(meetings)
  const totals = await readEffort(meetings, actor, midnight(previous), midnight(next))
  function rowsFor(from, to) {
    const lo = midnight(from),
      hi = Math.min(midnight(to), asOf + 1)
    const rows = []
    for (const m of meetings) {
      const begin = m.started || m.start
      const starts = begin >= lo && begin < hi
      const timed = !!m.started && m.ended > m.started
      if (!starts && !(timed && begin < lo && m.ended > lo)) continue
      sources.add(m.id)
      const row = {
        mid: m.id,
        begin,
        starts,
        category: classify(m),
        manual: !!m.reportCategory,
        duration: timed ? Math.max(0, Math.min(m.ended, hi) - Math.max(lo, begin)) : null,
        ms: null,
        items: [],
      }
      if (starts) {
        if (timed) row.fullDuration = m.ended - m.started
        if (cadence.has(m.id)) {
          row.cadence = cadence.get(m.id)
          for (const entry of row.cadence.prior) sources.add(entry.mid)
        }
      }
      const data = totals.get(m.id)
      if (data) {
        row.ms = Object.entries(data.daily).reduce((s, [d, v]) => (d >= from && d < to ? s + v : s), 0)
        if (starts) row.people = data.people
        row.incomplete = data.incomplete
      } else row.missing = !timed ? '未记录实际时长' : actor !== m.host ? '仅创建者可看人时' : '无可核实出席'
      if (starts)
        for (const i of m.items) {
          if (i.state !== 'include') continue
          const item = { id: i.id, kind: i.kind }
          if (i.kind === 'purpose') {
            row.purposeId ??= i.id
            continue
          }
          if (i.kind === 'decision') item.signed = !!i.confirmation
          else if (i.kind === 'task') {
            if (i.target) continue
            const t = tasks.get(i.task_id)
            if (t) {
              const origin = t.origin?.mid || t.history.find((e) => e.mid)?.mid || t.mid
              if (origin !== m.id) continue
              taskIds.add(t.id)
              sources.add(t.mid)
              item.status = t.status
              item.late = !['cancelled', 'done'].includes(t.status) && !!t.due && t.due < day(asOf)
            }
          } else if (i.kind === 'question') {
            const issue = byQuestion.get(JSON.stringify([m.id, i.id]))
            item.closed = !!i.resolution
            item.meetings = issue?.count || 1
            for (const u of issue?.updates || []) sources.add(u.mid)
          } else continue
          row.items.push(item)
        }
      rows.push(row)
    }
    rows.sort((a, b) => b.begin - a.begin || a.mid.localeCompare(b.mid))
    return { from, to: plus(to, -1), rows, ...group(rows) }
  }
  const current = rowsFor(start, next),
    prior = rowsFor(previous, start)
  return { version: 1, project, period, asOf, current, prior, sources: [...sources], taskIds: [...taskIds] }
}
function scopeCheck(index) {
  const docs = new Map(index.meetings.map((m) => [m.id, m]))
  return (body) =>
    body.sources.every((mid) => docs.has(mid)) &&
    body.taskIds.every((id) => index.tasks.has(id) && docs.has(index.tasks.get(id).mid))
}
function present(body, index, actor, snapshot) {
  const docs = new Map(index.meetings.map((m) => [m.id, m]))
  const { sources, taskIds, ...report } = body
  for (const section of [report.current, report.prior]) {
    for (const row of section.rows) {
      const m = docs.get(row.mid)
      row.title = m.title
      if (row.purposeId)
        row.purpose = m.items.find(
          (i) => i.kind === 'purpose' && i.id === row.purposeId && i.state === 'include',
        )?.title
      if (!snapshot && m.host === actor && row.starts) row.rev = m.rev
      for (const i of row.items) {
        const item = m.items.find((x) => x.id === i.id && x.state === 'include')
        i.title = item?.title || '条目不可用'
      }
    }
  }
  return { ...report, snapshot, categories }
}
async function subscriptions(actor, project) {
  return db
    .prepare('SELECT period,next_day FROM report_subscriptions WHERE owner_id=? AND project_id=?')
    .all(actor, project)
}
export async function readReport(actor, input) {
  const { project, period, date, snapshot } = selection
    .extend({ snapshot: z.string().uuid().optional() })
    .parse(input)
  const asOf = now()
  check(dates(period, date).start <= day(asOf), '不能生成未来周期的报告')
  const index = await projectIndex(project, actor)
  check(index.meetings.length, '暂无可查看的已发布会议', 404)
  const allowed = scopeCheck(index)
  const history = []
  let saved
  const prior = await db
    .prepare(
      `SELECT id,created_ms,from_day,slot,body->'sources' AS sources,body->'taskIds' AS tasks,
       CASE WHEN id=? THEN body END AS selected FROM report_snapshots
       WHERE owner_id=? AND project_id=? AND period=? ORDER BY created_ms DESC`,
    )
    .all(snapshot || '', actor, project, period)
  for (const r of prior) {
    if (!allowed({ sources: decode(r.sources), taskIds: decode(r.tasks) })) continue
    history.push({ id: r.id, at: Number(r.created_ms), start: r.from_day, auto: r.slot === 'auto' })
    if (r.id === snapshot) saved = decode(r.selected)
  }
  check(!snapshot || saved, '报告不存在或访问权限已变化', 404)
  const body = saved || (await build(index, actor, { project, period, date }, asOf))
  return {
    ...present(body, index, actor, snapshot),
    history,
    subscriptions: await subscriptions(actor, project),
  }
}
async function archive(actor, selection, automatic, asOf) {
  const index = await projectIndex(selection.project, actor)
  const body = await build(index, actor, selection, asOf)
  if (!body.current.rows.length) {
    if (automatic) return null
    check(false, '本期没有可归档的已发布会议')
  }
  const key = id()
  await db
    .prepare(
      `INSERT INTO report_snapshots(id,owner_id,project_id,period,from_day,created_ms,slot,body)
   VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
    )
    .run(
      key,
      actor,
      body.project,
      body.period,
      body.current.from,
      asOf,
      automatic ? 'auto' : key,
      JSON.stringify(body),
    )
  return key
}
export async function saveReport(actor, input) {
  const sel = selection.parse(input)
  check(dates(sel.period, sel.date).start <= day(), '不能生成未来周期的报告')
  return atomic(async () => ({ id: await archive(actor, sel, false, now()) }))
}
export async function subscribe(actor, input) {
  const sub = z.object({ project, period, enabled: z.boolean() }).parse(input)
  return atomic(async () => {
    if (sub.enabled) {
      check((await projectIndex(sub.project, actor)).meetings.length, '没有可订阅的已发布会议', 404)
      await db
        .prepare(
          'INSERT INTO report_subscriptions(owner_id,project_id,period,next_day) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
        )
        .run(actor, sub.project, sub.period, dates(sub.period, day()).next)
    } else
      await db
        .prepare('DELETE FROM report_subscriptions WHERE owner_id=? AND project_id=? AND period=?')
        .run(actor, sub.project, sub.period)
    return {}
  })
}
// Opt-in, owner-only archives. Catch up the last completed period on restart.
export async function runReports(asOf = now()) {
  const today = day(asOf)
  const due = await db
    .prepare('SELECT * FROM report_subscriptions WHERE next_day<=? ORDER BY next_day LIMIT 30')
    .all(today)
  for (const s of due) {
    await atomic(async () => {
      const keys = [s.owner_id, s.project_id, s.period]
      const row = await db
        .prepare('SELECT next_day FROM report_subscriptions WHERE owner_id=? AND project_id=? AND period=?')
        .get(...keys)
      if (!row || row.next_day > today) return
      const { previous, next } = dates(s.period, today)
      const saved = await archive(
        s.owner_id,
        { project: s.project_id, period: s.period, date: previous },
        true,
        asOf,
      )
      await db
        .prepare('UPDATE report_subscriptions SET next_day=? WHERE owner_id=? AND project_id=? AND period=?')
        .run(next, ...keys)
      if (saved) signal(s.owner_id)
    })
  }
}
export async function changeCategory(actor, mid, input) {
  const { category, rev } = z
    .object({ category: z.enum(categories).nullable(), rev: z.number().int() })
    .parse(input)
  return atomic(async () => {
    const m = await meeting(mid, actor, true)
    check(m.status === 'published' && !m.blocked.includes(actor), '仅可修正已发布会议分类', 403)
    requireRev(m, rev)
    if (category) m.reportCategory = category
    else delete m.reportCategory
    await audit(mid, actor, '修正会议分类', category || '恢复自动分类')
    await update(m)
    return { category: classify(m) }
  })
}
