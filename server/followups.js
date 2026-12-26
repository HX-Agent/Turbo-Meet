import { z } from 'zod'
import {
  all,
  audit,
  atomic,
  check,
  get,
  id,
  listDocuments,
  member,
  now,
  put,
  update,
  meeting,
  notice,
} from './db.js'
import { isDate } from './extract.ts'
import { canReview } from './roles.js'

const identifier = z.string().trim().min(1).max(120)
const followupPrefix = 'followup:'
const statuses = new Set(['pending', 'needs_review', 'resolved', 'converted'])

export function followupId(mid, item) {
  return followupPrefix + mid + ':' + item
}

function isPublishedFor(m, uid) {
  return m?.status === 'published' && member(m, uid) && !m.blocked?.includes(uid)
}

function normalize(record) {
  if (
    !record ||
    record.kind !== 'followup' ||
    !record.id?.startsWith(followupPrefix) ||
    !record.source?.mid ||
    !record.source?.item
  )
    return null
  if (!statuses.has(record.status)) return null
  return {
    ...record,
    refs: [...new Set(record.refs || [])],
    history: Array.isArray(record.history) ? record.history : [],
    carried: Array.isArray(record.carried) ? record.carried : [],
  }
}

async function records() {
  return (await all('followup')).map(normalize).filter(Boolean)
}

async function documents(project, uid) {
  const docs = await listDocuments(uid, { project_id: project })
  return docs.filter((m) => m.project_id === project && isPublishedFor(m, uid))
}

function sourceInfo(record, docs) {
  const m = docs.get(record.source.mid)
  if (!m) return null
  const item = (m.items || []).find((entry) => entry.id === record.source.item)
  return {
    id: m.id,
    title: m.title,
    project_id: m.project_id,
    start: m.start,
    published: m.published,
    expires: m.expires,
    purged: !!m.purged,
    itemPresent: !!item,
  }
}

function evidenceAvailable(record, source) {
  return (
    !!source &&
    source.itemPresent &&
    !source.purged &&
    (!source.expires || source.expires > now()) &&
    record.refs.length > 0
  )
}

/**
 * Materialize unresolved question items as stable records. The source meeting and
 * item form the identity, so retries and repeated publication cannot duplicate it.
 * This deliberately does not create notices, tasks, or reminders.
 */
export async function syncFollowups(m, actor, sourceRevision = m.rev + 1) {
  if (m.status !== 'published') return []
  const current = new Map(
    m.items
      .filter((item) => item.kind === 'question' && item.state === 'include')
      .map((item) => [item.id, item]),
  )
  const existing = (await records()).filter((r) => r.source.mid === m.id)
  const output = []
  for (const item of current.values()) {
    const id = followupId(m.id, item.id)
    const previous = existing.find((r) => r.id === id)
    const status = item.resolution ? 'resolved' : previous?.status === 'converted' ? 'converted' : 'pending'
    const record = {
      ...(previous || {
        id,
        kind: 'followup',
        project_id: m.project_id,
        created: now(),
        history: [],
        carried: [],
      }),
      source: {
        mid: m.id,
        item: item.id,
        revision: sourceRevision,
      },
      title: item.title,
      reason: item.reason || '',
      refs: [...new Set(item.refs || [])],
      suggestedOwner: item.owner || item.followupOwner || '',
      status,
      updated: now(),
      needsReview: false,
    }
    if (!previous) record.history.push({ action: 'created', at: record.updated, by: actor })
    else if (previous.status !== status || previous.title !== record.title)
      record.history.push({ action: status === 'resolved' ? 'resolved' : 'updated', at: record.updated, by: actor })
    await put('followup', record)
    output.push(record)
  }
  for (const previous of existing) {
    if (current.has(previous.source.item) || previous.status !== 'pending') continue
    const changed = {
      ...previous,
      status: 'needs_review',
      needsReview: true,
      updated: now(),
      history: [...previous.history, { action: 'source_removed', at: now(), by: actor }],
    }
    await put('followup', changed)
    output.push(changed)
  }
  return output
}

export async function listFollowups(project, actor, targetMid = '') {
  project = identifier.parse(project)
  const docs = new Map((await documents(project, actor)).map((m) => [m.id, m]))
  let target = null
  if (targetMid) {
    target = await meeting(targetMid, actor)
    check(target.project_id === project, '会议项目不匹配', 404)
  }
  const carried = new Set((target?.followups || []).map((x) => x.id))
  return (await records())
    .filter((r) => r.project_id === project && ['pending', 'needs_review'].includes(r.status))
    .map((r) => {
      const source = sourceInfo(r, docs)
      if (!source) return null
      return {
        ...r,
        sourceMeeting: source,
        evidence: evidenceAvailable(r, source),
        carried: carried.has(r.id),
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
}

async function loadVisibleFollowup(followupIdValue, actor) {
  const record = normalize(await get('followup', identifier.parse(followupIdValue)))
  check(record, '待确认事项不存在', 404)
  const source = await meeting(record.source.mid, actor)
  check(isPublishedFor(source, actor) && source.project_id === record.project_id, '没有可访问的来源会议', 404)
  return { record, source }
}

export async function carryFollowup(mid, actor, input) {
  return atomic(async () => {
    const { followup_id } = z.object({ followup_id: identifier }).parse(input)
    const target = await meeting(mid, actor)
    check(target.host === actor || (target.status === 'review' && canReview(target, actor)), '只有会议审核权限人员可以带入遗留事项', 403)
    check(['scheduled', 'live', 'review'].includes(target.status), '当前会议不可带入遗留事项', 409)
    const { record, source } = await loadVisibleFollowup(followup_id, actor)
    check(source.id !== target.id, '不能把本次会议事项带回本次会议', 409)
    check(source.project_id === target.project_id, '事项不属于当前项目', 404)
    check(['pending', 'needs_review'].includes(record.status), '事项已关闭或已转任务', 409)
    target.followups ||= []
    const previous = target.followups.find((x) => x.id === record.id)
    if (previous) return { ...previous, duplicate: true }
    const link = {
      id: record.id,
      source_mid: record.source.mid,
      source_item: record.source.item,
      carriedAt: now(),
      by: actor,
      target_item: '',
    }
    target.followups.push(link)
    await audit(target.id, actor, '带入遗留事项', record.title)
    await update(target)
    record.carried = [...record.carried, { mid: target.id, at: link.carriedAt, by: actor }]
    record.updated = now()
    await put('followup', record)
    return link
  })
}

export async function convertFollowup(mid, actor, followupIdValue, input) {
  return atomic(async () => {
    const { owner, due } = z
      .object({ owner: identifier, due: z.string().trim().min(1).max(10) })
      .parse(input)
    check(isDate(due), '请选择有效截止日期')
    const target = await meeting(mid, actor)
    check(target.host === actor || (target.status === 'review' && canReview(target, actor)), '只有会议审核权限人员可以转为任务', 403)
    check(['scheduled', 'live', 'review', 'published'].includes(target.status), '当前会议不可转为任务', 409)
    const { record, source } = await loadVisibleFollowup(followupIdValue, actor)
    check(source.project_id === target.project_id, '事项不属于当前项目', 404)
    check(target.followups?.some((item) => item.id === record.id), '请先把事项带入当前会议', 409)
    if (record.status === 'converted' && record.task_id) {
      const existing = await get('task', record.task_id)
      check(existing, '原任务记录不存在，请联系管理员', 409)
      return { ...existing, duplicate: true }
    }
    check(['pending', 'needs_review'].includes(record.status), '事项已关闭或已转任务', 409)
    const user = await get('user', owner)
    check(
      user && !user.disabled && !owner.startsWith('rec-') && !owner.startsWith('agent-'),
      '请选择有效的内部负责人',
    )
    const at = now()
    const task = {
      id: id(),
      host: target.host,
      mid: target.id,
      project_id: target.project_id,
      title: record.title,
      owner,
      collaborators: [],
      due,
      status: 'pending',
      updated: at,
      members: [...target.participants],
      origin: { mid: record.source.mid, item_id: record.source.item, followup_id: record.id },
      history: [
        {
          at,
          by: actor,
          action: '遗留事项转任务',
          item_id: record.source.item,
          mid: target.id,
          note: record.reason,
          owner,
          due,
          title: record.title,
        },
      ],
    }
    await put('task', task)
    record.status = 'converted'
    record.task_id = task.id
    record.owner = owner
    record.due = due
    record.updated = at
    record.history = [...record.history, { action: 'converted', at, by: actor, task_id: task.id }]
    await put('followup', record)
    await audit(target.id, actor, '遗留事项转为任务', record.title + ' · ' + owner + ' · ' + due)
    await notice(owner, target.id, '新任务 · ' + record.title, task.id)
    return task
  })
}
