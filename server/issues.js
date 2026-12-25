import { z } from 'zod'
import { cfg } from './config.js'
import { db, atomic, all, check, signal, member, meeting, visibleTasks, id, now } from './db.js'
import { canSign } from './domain.js'
import { similar, day } from './extract.js'

if (!cfg.serverMode)
  db.exec(`CREATE TABLE IF NOT EXISTS issue_events (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  issue_mid text NOT NULL,
  issue_item text NOT NULL,
  source_mid text NOT NULL,
  source_item text NOT NULL,
  action text NOT NULL CHECK(action IN ('link','unlink','replace','undo')),
  link_id text REFERENCES issue_events(id),
  previous_id text REFERENCES issue_events(id),
  actor text NOT NULL,
  at_ms bigint NOT NULL,
  CHECK ((action='link') = (link_id IS NULL)),
  CHECK ((action IN ('replace','undo')) = (previous_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS issue_project_events ON issue_events(project_id,at_ms);`)

const identifier = z.string().trim().min(1).max(120)
const ref = (mid, item) => JSON.stringify([mid, item])
const kinds = new Set(['decision', 'task', 'topic', 'fact', 'viewpoint', 'question'])
const accessible = (m, actor) => m.status === 'published' && member(m, actor) && !m.blocked?.includes(actor)

// Do not aggregate audio, transcripts, drafts or private notes to build a project view.
async function published(project, actor) {
  if (!cfg.serverMode) return all('meeting').filter((m) => m.project_id === project && accessible(m, actor))
  return (
    await db.query(
      `SELECT m.id,m.title,m.host_id AS host,m.rev,m.project_id,
      m.body->'started' AS started,m.body->'ended' AS ended,m.body->'start' AS start, m.body->'published' AS published,
      m.body->>'reportCategory' AS "reportCategory",p.content->>'summary' AS summary,
      m.body->'purged' AS purged,m.body->'expires' AS expires, p.content->'items' AS items
    FROM meetings m JOIN meeting_members mm ON m.id=mm.meeting_id JOIN minutes p ON p.meeting_id=m.id
    WHERE m.project_id=$1 AND m.status='published' AND mm.user_id=$2 AND NOT mm.blocked`,
      [project, actor],
    )
  ).rows
}

// An event log keeps corrections without updating the original minutes. seq, not wall time,
// determines the order when several clients act in the same millisecond.
async function graph(project) {
  const rows = await db
    .prepare('SELECT * FROM issue_events WHERE project_id=? ORDER BY ' + (cfg.serverMode ? 'seq' : 'rowid'))
    .all(project)
  const links = new Map()
  for (const e of rows) {
    if (e.action === 'link') links.set(e.id, e)
    if (e.action === 'unlink') links.delete(e.link_id)
    if (e.action === 'replace' || e.action === 'undo') {
      const current = links.get(e.link_id),
        old = links.get(e.previous_id)
      if (!current || !old) continue
      if (e.action === 'replace') {
        current.prior = old.id
        current.changed = { by: e.actor, at: Number(e.at_ms), event: e.id }
        old.next = current.id
      } else {
        delete current.prior
        delete current.changed
        delete old.next
      }
    }
  }
  return links
}
const target = z.object({ mid: identifier, item: identifier })
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('link'), issue: target, source: target }),
  z.object({ action: z.literal('unlink'), link: identifier }),
  z.object({ action: z.literal('replace'), link: identifier, previous: identifier }),
  z.object({ action: z.literal('undo'), link: identifier, previous: identifier, event: identifier }),
])
const at = (m) => m.started || m.start
const compare = (a, b) => at(a) - at(b) || a.published - b.published || a.id.localeCompare(b.id)
const lookup = (m, key) => m.items.find((i) => i.id === key && i.state === 'include' && kinds.has(i.kind))
const keyOfEntry = (e) => ref(e.mid, e.item)
const currentItem = (m, item) => ({ mid: m.id, item: item.id })
const pair = (e) => [ref(e.issue_mid, e.issue_item), ref(e.source_mid, e.source_item)]
const sameIssue = (a, b) => a.issue_mid === b.issue_mid && a.issue_item === b.issue_item

export async function changeIssue(project, actor, input) {
  project = identifier.parse(project)
  const cmd = command.parse(input)
  return atomic(async () => {
    async function load(mid) {
      const m = await meeting(mid, actor)
      check(m.project_id === project && accessible(m, actor), '没有可访问的已发布记录', 404)
      return m
    }
    const links = await graph(project)
    const action = cmd.action
    const edge =
      action === 'link'
        ? {
            issue_mid: cmd.issue.mid,
            issue_item: cmd.issue.item,
            source_mid: cmd.source.mid,
            source_item: cmd.source.item,
          }
        : links.get(cmd.link)
    check(edge, '关联不存在或已更新', 404)
    const root = await load(edge.issue_mid),
      source = await load(edge.source_mid)
    const item = lookup(source, edge.source_item)
    check(lookup(root, edge.issue_item)?.kind === 'question' && item, '条目不可用', 404)
    const involved = [source, root]
    if (action === 'link') {
      check(source.host === actor, '仅本次会议创建者可添加关联', 403)
      check(
        compare(root, source) <= 0 && (root.id !== source.id || item.kind !== 'question'),
        '请选择本次或更早会议中的问题',
      )
      check(
        ![...links.values()].some(
          (e) => sameIssue(e, edge) && e.source_mid === source.id && e.source_item === item.id,
        ),
        '已关联该条目',
        409,
      )
    } else if (action === 'unlink') {
      check(actor === source.host || actor === root.host, '仅相关会议创建者可解除关联', 403)
      check(!edge.prior && !edge.next, '该关联已锁定，请联系项目授权人核对', 409)
    } else {
      const prior = links.get(cmd.previous)
      check(prior && sameIssue(edge, prior), '原关联不可用', 404)
      const older = await load(prior.source_mid)
      involved.push(older)
      const prev = lookup(older, prior.source_item)
      check(
        canSign(source, actor) || (action === 'undo' && cfg.approvers.get(project)?.includes(actor)),
        '需要项目签认权限',
        403,
      )
      check(
        item.kind === 'decision' && item.confirmation && prev?.kind === 'decision' && prev.confirmation,
        '仅限两条已签认的决策',
        409,
      )
      check(older.id !== source.id && compare(older, source) < 0, '新决策必须来自后续会议', 409)
      if (action === 'replace') {
        check(!edge.prior && !prior.next, '决策关系已变化，请核对', 409)
      } else check(edge.prior === prior.id && edge.changed?.event === cmd.event, '替代关系已变化', 409)
    }
    await db
      .prepare(
        `INSERT INTO issue_events
      (id,project_id,issue_mid,issue_item,source_mid,source_item,action,link_id,previous_id,actor,at_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id(),
        project,
        root.id,
        edge.issue_item,
        source.id,
        item.id,
        action,
        cmd.link || null,
        cmd.previous || null,
        actor,
        now(),
      )
    for (const uid of [root.host, ...root.participants])
      if (involved.every((m) => accessible(m, uid))) signal(uid)
    return { ok: true }
  })
}

function matches(a, b) {
  const clean = (s) =>
    s
      .toLowerCase()
      .replace(/[\p{P}\s]|是否|未决|待确认|问题|决定|需要|可以|方案|解决|负责|提交|确认|完成|跟进/gu, '')
  const x = clean(a),
    y = clean(b)
  if (Math.min(x.length, y.length) < 2) return false
  if (similar(x, y)) return true
  const grams = new Set([...x].slice(2).map((_, i) => x.slice(i, i + 3)))
  return [...grams].some((t) => y.includes(t))
}
// Expand an edge only after both ends pass the caller's current meeting ACL.
export async function issueView(project, actor, mid) {
  return (await projectIndex(project, actor, mid)).issues
}
export async function projectIndex(project, actor, mid) {
  project = identifier.parse(project)
  const meetings = await published(project, actor)
  const docs = new Map(meetings.map((m) => [m.id, m]))
  const source = mid && docs.get(mid)
  if (mid) check(source, '会议不可用', 404)
  const entries = new Map(),
    roots = new Map(),
    tasks = new Map(),
    byTask = new Map()
  const visible = await visibleTasks(actor)
  for (const t of visible) if (t.project_id === project && docs.has(t.mid)) tasks.set(t.id, t)
  const links = await graph(project)
  for (const m of meetings)
    for (const i of m.items) {
      if (i.state !== 'include' || !kinds.has(i.kind)) continue
      const key = ref(m.id, i.id)
      const entry = {
        ...currentItem(m, i),
        meeting: m.title,
        start: at(m),
        title: i.title,
        kind: i.kind,
        reason: i.reason,
        manual: i.manual,
        evidence: !m.purged && (!m.expires || m.expires > now()) && !!i.refs?.length,
      }
      if (i.kind === 'decision') {
        entry.signed = i.confirmation && { by: i.confirmation.by, at: i.confirmation.at }
      }
      if (i.kind === 'task' && i.task_id) {
        const t = tasks.get(i.task_id)
        entry.task = t ? { id: t.id, status: t.status, owner: t.owner, due: t.due, updated: t.updated } : null
        if (!byTask.has(i.task_id)) byTask.set(i.task_id, [])
        byTask.get(i.task_id).push(entry)
      }
      entries.set(key, entry)
      if (i.kind === 'question') {
        roots.set(key, {
          ...entry,
          rev: m.rev,
          manage: m.host === actor,
          resolution: i.resolution,
          history: i.resolutionHistory || [],
          updates: [],
          candidates: [],
        })
      }
    }
  const shown = new Map()
  for (const e of links.values()) {
    const [a, b] = pair(e),
      root = roots.get(a),
      entry = entries.get(b)
    if (!root || !entry) continue
    const update = {
      ...entry,
      link: e.id,
      by: e.actor,
      at: Number(e.at_ms),
      removable: root.manage || docs.get(entry.mid).host === actor,
    }
    shown.set(e.id, update)
    root.updates.push(update)
  }
  for (const [key, root] of roots) {
    const existing = new Set(root.updates.map((u) => ref(u.mid, u.item)))
    const inferred = []
    for (const u of root.updates) {
      const edge = links.get(u.link)
      if (edge.prior && shown.has(edge.prior)) {
        u.replaces = edge.prior
        u.change = edge.changed
        u.canUndo = !!cfg.approvers.get(project)?.includes(actor)
        const prior = shown.get(edge.prior)
        prior.replacedBy = u.link
        entries.get(keyOfEntry(prior)).replacedBy = true
        entries.get(keyOfEntry(u)).replaces = true
      }
      if (u.signed && cfg.approvers.get(project)?.includes(actor) && u.evidence) u.canReplace = true
      if (u.kind === 'task') {
        const taskId = lookup(docs.get(u.mid), u.item).task_id
        for (const related of byTask.get(taskId) || []) {
          const k = ref(related.mid, related.item)
          if (existing.has(k)) continue
          existing.add(k)
          inferred.push({ ...related, sameTask: true })
        }
      }
    }
    root.updates.push(...inferred)
    root.updates.sort((a, b) => compare(docs.get(a.mid), docs.get(b.mid)))
    root.count = new Set([root.mid, ...root.updates.map((u) => u.mid)]).size
    if (source && compare(docs.get(root.mid), source) <= 0) {
      root.selectable = true
      if (!root.resolution)
        for (const i of source.items) {
          const k = ref(mid, i.id)
          if (
            entries.has(k) &&
            !existing.has(k) &&
            k !== key &&
            !(root.mid === mid && i.kind === 'question') &&
            matches(i.title, root.title)
          )
            root.candidates.push(i.id)
        }
    }
  }
  return {
    entries,
    meetings,
    tasks,
    issues: [...roots.values()].sort(
      (a, b) => Number(!!a.resolution) - Number(!!b.resolution) || b.start - a.start,
    ),
  }
}

export function memoryIntent(q) {
  return /跨会|项目.*(?:问题|决策|决定|遗留)|历史.*(?:问题|决定|决策|任务)|遗留问题|之前.*讨论|讨论过几次|决策.*(?:变化|变更|替代|演变)|上次.*(?:问题|决定|决策|任务)/.test(
    q,
  )
}
const taskLabels = {
  pending: '待接收',
  doing: '进行中',
  done: '已完成',
  cancelled: '已取消',
  blocked: '已阻塞',
  delay: '已延期',
  wrong: '反馈误派',
}
function describe(e) {
  if (e.kind === 'decision')
    return e.replacedBy ? '已被替代' : e.replaces ? '新签认决定' : e.signed ? '已签认' : '待签认'
  if (e.kind === 'task')
    return e.task ? '任务 · ' + taskLabels[e.task.status] + ' · ' + e.task.due + ' 截止' : '任务记录'
  if (e.kind === 'question') return '问题'
  return '进展'
}
export async function memoryAnswer(m, actor, q) {
  const changes = /变化|变更|替代|演变/.test(q)
  const decisions = /决策|决定/.test(q)
  const tasks = /任务|待办/.test(q)
  const active = /未决|未解决|遗留|没解决|未关闭/.test(q)
  const query = q.replace(
    /这个|哪些|是否|还有|已经|什么|相关|关于|发生|怎么|之前|上次|现在|项目|历史|跨会|问题|会议|的|未决|未解决|遗留|没解决|未关闭|讨论过几次|讨论|决策|决定|变化|变更|替代|演变|情况|记录|最近|进展|任务|待办|进度|是谁|负责|有|了|吗|请问|[\p{P}\s]/gu,
    '',
  )
  const { issues, entries } = await projectIndex(m.project_id, actor)
  const hit = (e) => query.length < 2 || matches(query, e.title) || e.title.includes(query)
  const sources = new Map()
  const cite = (e) =>
    sources.set(keyOfEntry(e), { mid: e.mid, item: e.item, meeting: e.meeting, title: e.title })
  function line(e) {
    cite(e)
    return day(e.start) + ' · ' + describe(e) + ' · ' + e.title
  }
  let lines = []
  const last = /上次/.test(q)
  if (!changes && !active && (last || decisions || tasks)) {
    const records = [...entries.values()]
      .filter(
        (e) =>
          (!last || (e.mid !== m.id && e.start < at(m))) &&
          (decisions ? e.kind === 'decision' : tasks ? e.kind === 'task' : e.kind === 'question') &&
          hit(e),
      )
      .sort((a, b) => b.start - a.start || b.mid.localeCompare(a.mid))
    lines = records
      .filter((e) => !last || e.mid === records[0].mid)
      .slice(0, 10)
      .map(line)
  } else {
    const roots = issues.filter(
      (r) =>
        (!active || !r.resolution) &&
        (!changes || r.updates.some((u) => u.replaces)) &&
        [r, ...r.updates].some(hit),
    )
    lines = roots.slice(0, 6).map((r) => {
      cite(r)
      const events = r.updates.filter((e) => !changes || e.replaces || e.replacedBy).slice(-3)
      return [
        r.title + ' · ' + (r.resolution ? '已关闭' : '跟踪中') + ' · 可见关联 ' + r.count + ' 场',
        ...events.map(line),
      ].join('\n')
    })
  }
  return {
    tool: '跨会跟踪',
    text: lines.length
      ? lines.join('\n\n') + '\n仅列本项目可见的已发布记录，任务显示当前状态。'
      : '没有找到你可见的匹配记录。可在项目的问题跟踪中查看已关联事项。',
    refs: [],
    sources: [...sources.values()],
  }
}
