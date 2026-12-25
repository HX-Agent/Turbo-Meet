import { z } from 'zod'
import { connected, destination, externalTask } from './task-port.ts'
import { canReview, manages } from './roles.js'
import {
  id,
  now,
  put,
  get,
  all,
  update,
  check,
  notice,
  audit,
  emit,
  enqueue,
  people,
  visibleTasks,
  requireRev,
  member,
  listDocuments,
  meetingHistory,
} from './db.js'
import { cfg } from './config.ts'
import { pinModels } from './models.ts'
import { isDate, day, similar, parseText, rules, plus } from './extract.ts'

const name = z.string().trim().min(1).max(120)
const ids = z.array(name).max(200)
export const creation = z.object({
  title: name,
  project_id: name.default('日常协作'),
  start: z.number().int().min(946656000000).max(4102416000000).optional(),
  duration: z.number().int().min(5).max(480).default(60),
  participants: ids.default([]),
  agenda: z.union([z.string().max(5000), z.array(name)]).default(''),
  context: z.record(z.string(), z.unknown()).default({}),
  record: z.boolean().default(false),
  useAI: z.boolean().default(false),
  liveAI: z.boolean().default(false),
  localText: z.boolean().default(false),
  audioModel: z.string().max(64).optional(),
  textModel: z.string().max(64).optional(),
})
export async function invite(m, participants, by) {
  for (const uid of new Set(participants)) {
    if (m.host === uid || m.participants.includes(uid)) continue
    const user = await get('user', uid)
    check(user && !user.disabled, '参会人不存在或已停用 ' + uid)
    m.participants.push(uid)
    m.rsvp[uid] = 'pending'
    await notice(uid, m.id, '邀请你参加「' + m.title + '」')
  }
  await audit(m.id, by, '邀请参会人', participants.join('、'))
}
export async function create(input, host) {
  const data = creation.parse(input)
  check(JSON.stringify(data.context).length <= 16000, '会议背景过长')
  const plan = await pinModels(data)
  delete data.textModel
  delete data.audioModel
  delete data.localText
  const m = {
    ...data,
    agenda: Array.isArray(data.agenda) ? data.agenda.join('\n') : data.agenda,
    id: id(),
    host,
    roleRev: 0,
    participants: [],
    rsvp: {},
    start: data.start || now(),
    status: 'scheduled',
    created: now(),
    rev: 0,
    items: [],
    summary: '',
    rows: [],
    media: [],
    blocked: [],
  }
  Object.assign(m, plan)
  await audit(m.id, host, '创建会议')
  await invite(m, data.participants, host)
  await emit(m.id, 'meeting.created', {
    participants: m.participants,
    start: m.start,
    title: m.title,
    project_id: m.project_id,
    link: cfg.base + '/#/meeting/' + m.id,
  })
  return await update(m)
}
export async function listFor(uid, query = {}) {
  const { project_id, q, person, from, to } = query
  const out = []
  for (const m of await listDocuments(uid, query)) {
    if (
      !member(m, uid) ||
      (project_id && project_id !== m.project_id) ||
      (person && !member(m, person)) ||
      (from && day(m.start) < from) ||
      (to && day(m.start) > to)
    )
      continue
    const { rows, items, summary, media, guest, blocked, context, matched, cohosts, reviewer, ...meta } = m
    const show = m.host === uid || m.status === 'published'
    if (
      q &&
      !matched &&
      ![
        m.title,
        m.project_id,
        m.agenda,
        ...(show
          ? [
              summary,
              ...items
                .filter((x) => x.state === 'include' || uid === m.host)
                .map((x) => x.title + ' ' + x.reason),
              ...rows.map((r) => r.text),
            ]
          : []),
      ].some((s) => s.toLowerCase().includes(q.toLowerCase()))
    )
      continue
    const unresolved =
      m.status === 'published'
        ? items
            .filter(
              (i) =>
                !i.resolution &&
                ((i.kind === 'question' && i.state === 'include') || (m.host === uid && i.state === 'hold')),
            )
            .map((i) => i.title)
        : []
    out.push({
      ...meta,
      unresolved,
      summary: show ? summary : '',
      link: cfg.base + '/#/meeting/' + m.id,
    })
  }
  return out.sort((a, b) => b.start - a.start)
}
export async function detail(m, uid, agent = false) {
  const { guest, blocked, context, cohosts, reviewer, ...dto } = m
  if (m.host === uid)
    return {
      ...dto,
      guestExpiry: guest?.expires,
      context,
      taskOptions: await prior(m),
      audit: await meetingHistory('audit', m.id),
    }
  if (!agent && manages(m, uid))
    return { ...dto, guestExpiry: guest?.expires, media: [], items: [], summary: '' }
  if (!agent && canReview(m, uid)) {
    const taskOptions = await prior(m)
    const editable = new Set(taskOptions.map((t) => t.id))
    return {
      ...dto,
      taskOptions,
      items: m.items.map((i) => ({ ...i, candidates: i.candidates?.filter((id) => editable.has(id)) })),
    }
  }
  if (m.status !== 'published') return { ...dto, rows: [], media: [], items: [], summary: '' }
  return { ...dto, items: m.items.filter((i) => i.state === 'include').map(({ candidates, ...i }) => i) }
}
export async function prior(m) {
  return (await visibleTasks(m.host)).filter(
    (t) => t.project_id === m.project_id && t.host === m.host && !['done', 'cancelled'].includes(t.status),
  )
}
export async function setProcessing(m) {
  m.status = 'processing'
  m.ended = now()
  m.expires = now() + cfg.days * 86400000
  await update(m)
  await enqueue(m.id, 'analysis', { rev: m.rev })
  await emit(m.id, 'meeting.ended')
}
export async function resolveItem(m, input) {
  const { item_id, reason, rev, reopen } = z
    .object({
      item_id: name,
      reason: z.string().trim().min(1).max(600),
      rev: z.number().int().optional(),
      reopen: z.boolean().default(false),
    })
    .parse(input)
  if (reopen || rev !== undefined) requireRev(m, rev)
  const item = m.items.find((i) => i.id === item_id)
  check(
    m.status === 'published' &&
      item &&
      (reopen ? !!item.resolution : !item.resolution) &&
      (item.kind === 'question' || item.state === 'hold'),
    '事项状态已变化，无法操作',
    409,
  )
  const event = { by: m.host, time: now(), reason }
  const history = (item.resolutionHistory ||= [])
  if (item.resolution && !history.length) history.push({ ...item.resolution, action: 'close' })
  history.push({ ...event, action: reopen ? 'reopen' : 'close' })
  if (reopen) delete item.resolution
  else item.resolution = event
  await audit(m.id, m.host, reopen ? '重新跟踪事项' : '关闭复盘事项', item.title)
  return await update(m)
}
export function canSign(m, uid) {
  return (
    m.status === 'published' &&
    !m.purged &&
    (!m.expires || m.expires > now()) &&
    member(m, uid) &&
    !m.blocked.includes(uid) &&
    !!cfg.approvers.get(m.project_id)?.includes(uid)
  )
}
export async function signDecision(m, actor, input) {
  check(canSign(m, actor), '仅项目授权人员可在证据有效期内签认', 403)
  const { rev, item_id } = z
    .object({ rev: z.number().int(), item_id: name, confirm: z.literal(true) })
    .parse(input)
  requireRev(m, rev)
  const item = m.items.find((i) => i.id === item_id && i.kind === 'decision' && i.state === 'include')
  check(item && !item.confirmation, '该候选已签认或不存在', 409)
  check(item.refs.length && item.refs.every((id) => m.rows.some((r) => r.id === id)), '签认需要有效原文')
  item.confirmation = { by: actor, at: now(), project: m.project_id, revision: m.rev }
  await audit(m.id, actor, '签认正式决策', item.id)
  await update(m)
  if (actor !== m.host) await notice(m.host, m.id, '决策已签认 · ' + item.title)
  await emit(m.id, 'decision.confirmed', { item_id, by: actor, at: item.confirmation.at })
}

function taskSnapshot(t) {
  return {
    title: t.title,
    owner: t.owner,
    due: t.due,
    collaborators: [...(t.collaborators || [])],
    status: t.status,
  }
}

function itemSnapshot(i, status = 'pending') {
  return {
    title: i.title,
    owner: i.owner,
    due: i.due,
    collaborators: [...(i.collaborators || [])],
    status,
  }
}

function sameTaskSnapshot(a, b) {
  return (
    a.title === b.title &&
    a.owner === b.owner &&
    a.due === b.due &&
    a.status === b.status &&
    JSON.stringify(a.collaborators || []) === JSON.stringify(b.collaborators || [])
  )
}

async function taskDelivery(t, revision, title, proposalId = null, extraRecipients = []) {
  const recipients = new Set([t.host, t.owner, ...(t.collaborators || []), ...extraRecipients].filter(Boolean))
  for (const uid of recipients) {
    const deliveryId = 'task-delivery:' + t.id + ':' + revision + ':' + uid
    if (await get('task_delivery', deliveryId)) continue
    const noticeId = 'notice:' + deliveryId
    await notice(uid, t.mid, title, t.id, { id: noticeId, deliveryId })
    await put('task_delivery', {
      id: deliveryId,
      taskId: t.id,
      proposalId,
      meetingId: t.mid,
      recipient: uid,
      revision,
      channel: 'in_app',
      title,
      status: 'sent',
      attempts: 1,
      createdAt: now(),
      sentAt: now(),
    })
  }
}

async function markProposalSource(proposal, status, effective = null) {
  const meeting = await get('meeting', proposal.meetingId)
  if (!meeting) return
  if (proposal.itemId) {
    const item = meeting.items.find((row) => row.id === proposal.itemId)
    if (item?.taskChange) {
      item.taskChange.status = status
      if (effective) item.taskChange.effective = effective
    }
  } else if (meeting.taskChangeSuggestions) {
    const suggestion = meeting.taskChangeSuggestions.find((row) => row.id === proposal.id)
    if (suggestion) suggestion.status = status
  }
  await update(meeting)
}

export async function taskProposals(uid, status = '') {
  const wanted = status ? new Set(status.split(',').filter(Boolean)) : null
  return (await all('task_proposal'))
    .filter((p) =>
      (p.approver === uid || p.proposer === uid) && (!wanted || wanted.has(p.status)),
    )
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((p) => ({ ...p, canApprove: p.status === 'pending' && p.approver === uid }))
}

export async function decideTaskProposal(proposalId, uid, approve, reason = '') {
  const proposal = await get('task_proposal', proposalId)
  check(proposal && proposal.approver === uid, '无权处理该任务更正', 403)
  check(proposal.status === 'pending', '任务更正已处理', 409)
  if (!approve) {
    proposal.status = 'rejected'
    proposal.decidedBy = uid
    proposal.decidedAt = now()
    proposal.decisionReason = reason
    await put('task_proposal', proposal)
    await markProposalSource(proposal, 'rejected')
    await notice(proposal.proposer, proposal.meetingId, '任务更正已驳回 · ' + proposal.after.title, proposal.taskId)
    await audit(proposal.meetingId, uid, '驳回任务更正', proposal.taskId + ' · ' + (reason || '未填写原因'))
    return proposal
  }
  const task = await get('task', proposal.taskId)
  check(task, '原任务不存在', 404)
  check(task.history.length === proposal.baseRevision, '原任务已有更新，请先核对最新版本', 409)
  check(task.status !== 'done' || proposal.action !== 'cancel', '已完成任务不能取消', 409)
  const meeting = await get('meeting', proposal.meetingId)
  check(meeting, '来源会议不存在', 404)
  const after = proposal.after
  task.history.push({
    action: proposal.action === 'cancel' ? '会议建议取消已批准' : '会议更正已批准',
    at: now(),
    by: uid,
    note: proposal.reason || proposal.decisionReason || '',
    oldDue: task.due,
    due: after.due || task.due,
    owner: after.owner || task.owner,
    proposalId: proposal.id,
    mid: proposal.meetingId,
  })
  task.title = after.title
  task.owner = after.owner
  task.due = after.due
  task.collaborators = [...(after.collaborators || [])]
  task.status = after.status
  task.mid = proposal.meetingId
  task.members = [meeting.host, ...(meeting.participants || [])]
  if (externalTask(task)) task.sync = 'pending'
  task.updated = now()
  await put('task', task)
  if (externalTask(task) && task.delivery)
    await enqueue(proposal.meetingId, 'write', {
      task: task.id,
      revision: task.history.length,
      connection: task.delivery.key,
    })
  proposal.status = 'applied'
  proposal.decidedBy = uid
  proposal.decidedAt = now()
  proposal.appliedRevision = task.history.length
  await put('task_proposal', proposal)
  await markProposalSource(proposal, 'applied', after)
  await taskDelivery(task, task.history.length, '任务更正已生效 · ' + task.title, proposal.id)
  await audit(proposal.meetingId, uid, '批准并应用任务更正', task.id + ' · v' + task.history.length)
  await emit(proposal.meetingId, 'task.changed', {
    task_id: task.id,
    revision: task.history.length,
    proposal_id: proposal.id,
    status: task.status,
    due: task.due,
  })
  return proposal
}

export async function retryTaskDelivery(deliveryId, uid) {
  const delivery = await get('task_delivery', deliveryId)
  check(delivery && delivery.recipient === uid, '无权重试该通知', 403)
  check(delivery.status === 'failed', '当前通知无需重试', 409)
  const task = await get('task', delivery.taskId)
  check(task, '任务不存在', 404)
  await notice(uid, delivery.meetingId, '任务更新 · ' + task.title, task.id, {
    id: 'notice:' + delivery.id + ':retry:' + (delivery.attempts + 1),
    deliveryId: delivery.id,
  })
  delivery.status = 'sent'
  delivery.attempts = (delivery.attempts || 0) + 1
  delivery.sentAt = now()
  delivery.lastError = ''
  await put('task_delivery', delivery)
  return delivery
}

export const draftSchema = z.object({
  rev: z.number().int(),
  summary: z.string().trim().max(6000),
  items: z
    .array(
      z.object({
        id: name,
        kind: z.enum(['decision', 'task', 'question', 'fact', 'purpose', 'topic', 'viewpoint']),
        title: z.string().trim().min(1).max(500),
        reason: z.string().trim().max(1000).default(''),
        owner: z.string().max(120).default(''),
        due: z.string().max(10).default(''),
        target: z.string().max(120).default(''),
        refs: ids.default([]),
        manual: z.boolean().optional(),
        collaborators: ids.default([]),
        state: z.enum(['include', 'hold', 'omit']).default('include'),
      }),
    )
    .max(250),
  taskChanges: z
    .array(
      z.object({
        taskId: name,
        action: z.literal('cancel'),
        reason: z.string().trim().max(600).default(''),
      }),
    )
    .max(250)
    .default([]),
})
export async function review(m, body, publish, actor = m.host) {
  requireRev(m, body.rev)
  check(m.status === 'review', '当前会议不可编辑', 409)
  const { summary, items, taskChanges } = draftSchema.parse(body)
  check(new Set(items.map((i) => i.id)).size === items.length, '重复的条目编号')
  const old = await prior(m),
    targets = new Set(),
    titles = new Set()
  const directory = await people()
  const roster = directory.map((p) => p.id)
  const disabled = new Set(directory.filter((u) => u.disabled).map((u) => u.id))
  const drafts = []
  const proposals = []
  const rowIds = new Set(m.rows.map((r) => r.id))
  for (const item of items) {
    check(
      item.refs.every((ref) => rowIds.has(ref)),
      '引用的原文不存在',
    )
    item.refs = [...new Set(item.refs)]
    const before = m.items.find((i) => i.id === item.id)
    check(!before || before.kind === item.kind, '不能更改已有条目的类型')
    const manual = item.manual && (!before || before.manual)
    delete item.manual
    if (!item.refs.length && manual && item.kind !== 'decision') {
      item.manual = true
      const unchanged =
        before?.title === item.title &&
        before.reason === item.reason &&
        before.owner === item.owner &&
        before.due === item.due
      item.enteredBy = (unchanged && before.enteredBy) || actor
      item.enteredAt = (unchanged && before.enteredAt) || now()
    }
    if (publish && item.state === 'include') {
      check(
        item.refs.length || (item.manual && item.kind !== 'decision'),
        '请关联原文或暂缓该条。无原文请明确标注人工补录',
      )
      if (item.refs.length)
        check(!m.purged && (!m.expires || m.expires > now()), '原文已过保留期，请刷新', 409)
    }
    if (item.kind !== 'task') Object.assign(item, { owner: '', due: '', target: '', collaborators: [] })
    check(!item.due || isDate(item.due), '日期格式错误')
    check(!item.owner || roster.includes(item.owner), '请从目录选择负责人')
    check(
      item.collaborators.every((x) => roster.includes(x)),
      '协作人不在目录中',
    )
    item.collaborators = [...new Set(item.collaborators.filter((uid) => uid !== item.owner))]
    item.candidates = old.filter((t) => similar(t.title, item.title)).map((t) => t.id)
    if (!publish || item.kind !== 'task' || item.state !== 'include') continue
    check(item.owner && item.due, '任务缺少负责人或截止日期，请补齐或暂缓')
    check(
      ![item.owner, ...item.collaborators].some((uid) => disabled.has(uid)),
      '任务包含已停用成员，请更换人员',
    )
    const t = old.find((t) => t.id === item.target)
    check(!item.target || (t && !targets.has(t.id)), '原任务已完结、重复或没有更新权限')
    check(
      t || !old.some((t) => t.title === item.title && t.owner === item.owner),
      '已有同名任务，请选择更新原单',
    )
    check(!titles.has(item.title + ':' + item.owner), '本次存在重复任务，请合并')
    if (t) {
      check(!externalTask(t) || connected(cfg, t), '原任务的外部连接已暂停，请先恢复原连接或暂缓此项', 409)
      targets.add(t.id)
      check(!t.sync || t.sync === 'ok', '原任务尚未同步完成')
    }
    titles.add(item.title + ':' + item.owner)
    item.task_id = t?.id || id()
    if (!t) {
      drafts.push([item, null, null])
      continue
    }
    const beforeSnapshot = taskSnapshot(t)
    const afterSnapshot = itemSnapshot(item, t.status)
    if (sameTaskSnapshot(beforeSnapshot, afterSnapshot)) continue
    const proposalId = id()
    item.taskChange = {
      id: proposalId,
      action: 'update',
      status: 'pending',
      effective: beforeSnapshot,
    }
    proposals.push({
      id: proposalId,
      taskId: t.id,
      meetingId: m.id,
      projectId: m.project_id,
      meetingRev: m.rev + 1,
      baseRevision: t.history.length,
      action: 'update',
      before: beforeSnapshot,
      after: afterSnapshot,
      proposer: actor,
      approver: t.host,
      itemId: item.id,
      reason: item.reason || '',
      status: 'pending',
      createdAt: now(),
    })
    drafts.push([item, t, proposalId])
  }
  const cancelIds = new Set()
  for (const change of taskChanges) {
    check(!cancelIds.has(change.taskId), '同一任务不能重复提交取消建议')
    const t = old.find((row) => row.id === change.taskId)
    check(t && !['done', 'cancelled'].includes(t.status), '只能建议取消未完成任务')
    check(!targets.has(t.id), '已在本次纪要中更新的任务不能同时建议取消')
    check(change.reason, '建议取消需要填写原因')
    cancelIds.add(t.id)
    if (!publish) continue
    const proposalId = id()
    proposals.push({
      id: proposalId,
      taskId: t.id,
      meetingId: m.id,
      projectId: m.project_id,
      meetingRev: m.rev + 1,
      baseRevision: t.history.length,
      action: 'cancel',
      before: taskSnapshot(t),
      after: { ...taskSnapshot(t), status: 'cancelled' },
      proposer: actor,
      approver: t.host,
      itemId: null,
      reason: change.reason,
      status: 'pending',
      createdAt: now(),
    })
  }
  const route = destination(cfg, m.project_id)
  if (drafts.some(([, old]) => !old))
    check((body.taskRoute?.key ?? null) === (route?.key ?? null), '任务去向已变化，请刷新并重新确认', 409)
  if (publish) check(summary || items.some((i) => i.state === 'include'), '请填写纪要或至少保留一个条目')
  await put('version', {
    id: id(),
    mid: m.id,
    rev: m.rev,
    items: m.items,
    summary: m.summary,
    time: now(),
    by: actor,
  })
  Object.assign(m, {
    summary,
    items,
    taskChangeSuggestions: publish
      ? proposals.map((p) => ({ id: p.id, taskId: p.taskId, action: p.action, status: p.status }))
      : taskChanges,
  })
  if (publish) {
    m.status = 'published'
    m.published = now()
    for (const [i, old, proposalId] of drafts) {
      if (old && proposalId) {
        await put('task_proposal', proposals.find((p) => p.id === proposalId))
        continue
      }
      const t = {
        ...old,
        id: i.task_id,
        origin:
          old?.origin ||
          (old ? { mid: old.history.find((h) => h.mid)?.mid || old.mid } : { mid: m.id, item_id: i.id }),
        host: m.host,
        mid: m.id,
        project_id: m.project_id,
        title: i.title,
        owner: i.owner,
        collaborators: i.collaborators,
        due: i.due,
        status: old && old.owner === i.owner ? old.status : 'pending',
        updated: now(),
        members: [...m.participants],
        history: [
          ...(old?.history || []),
          {
            at: now(),
            by: actor,
            action: old ? '会议更新' : '会议派发',
            item_id: i.id,
            mid: m.id,
            note: i.reason,
            owner: i.owner,
            due: i.due,
            title: i.title,
          },
        ],
      }
      if (!old && route) t.delivery = route
      if (t.delivery) {
        t.sync = 'pending'
        await enqueue(m.id, 'write', { task: t.id, revision: t.history.length, connection: t.delivery.key })
      }
      await put('task', t)
      await taskDelivery(t, t.history.length, (old ? '任务更新 · ' : '新任务 · ') + t.title)
    }
    for (const p of proposals.filter((p) => p.action === 'cancel')) await put('task_proposal', p)
    for (const uid of m.participants) await notice(uid, m.id, '纪要已发布 · ' + m.title)
    if (actor !== m.host) await notice(m.host, m.id, '主持人已发布纪要 · ' + m.title)
    await emit(m.id, 'meeting.published', {
      project_id: m.project_id,
      summary: m.summary,
      items: items
        .filter((x) => x.state === 'include')
        .map(({ kind, title, reason, task_id, owner, due }) => ({
          kind,
          ...(kind === 'decision' ? { decision_status: 'pending' } : {}),
          title,
          reason,
          task_id,
          owner,
          due,
        })),
      link: cfg.base + '/#/meeting/' + m.id,
    })
  }
  await audit(
    m.id,
    actor,
    publish ? '确认发布' : '保存草稿',
    publish
      ? '下发 ' + drafts.filter(([, old, proposalId]) => !old && !proposalId).length + ' 项任务，待确认更正 ' + proposals.length + ' 项'
      : '版本 ' + m.rev,
  )
  return await update(m)
}
export async function taskChange(t, uid, input, external = false) {
  const { status, note, due } = z
    .object({
      status: z.enum(['pending', 'doing', 'done', 'blocked', 'delay', 'wrong', 'cancelled']),
      note: z.string().trim().max(600).default(''),
      due: z.string().default(''),
    })
    .parse(input)
  check(external || !externalTask(t), '请在原外部系统更新任务', 409)
  check(external || t.host === uid || t.owner === uid, '仅负责人和主持人可操作', 403)
  check(
    external || input.revision === undefined || input.revision === t.history.length,
    '任务进展已有更新，请核对最新记录',
    409,
  )
  check(t.status !== 'cancelled', '任务已取消', 409)
  if (status === 'cancelled') {
    check(external || uid === t.host, '仅创建者可取消任务', 403)
    check(t.status !== 'done' && !input.owner && !due, '不能取消已完成任务或同时改派')
  }
  check(!['wrong', 'delay', 'blocked', 'cancelled'].includes(status) || note, '请补充原因')
  check(!due || isDate(due), '请选择有效日期')
  check(status !== 'delay' || (due && due > t.due), '延期须选择更晚的日期')
  const previousOwner = t.owner
  if (!external && input.owner && input.owner !== t.owner) {
    const recipient = typeof input.owner === 'string' && (await get('user', input.owner))
    check(t.host === uid && recipient && !recipient.disabled && note, '改派请由主持人选择人员并填写原因')
    t.owner = input.owner
    t.collaborators = (t.collaborators || []).filter((person) => person !== t.owner)
  }
  t.history.push({
    action: status,
    at: now(),
    by: uid,
    note,
    due: due || t.due,
    oldDue: t.due,
    owner: t.owner,
  })
  t.updated = now()
  if (due) t.due = due
  t.status = status
  await put('task', t)
  await taskDelivery(t, t.history.length, '任务进展 · ' + t.title, null, previousOwner === t.owner ? [] : [previousOwner])
  await emit(t.mid, 'task.changed', { task_id: t.id, status, due: t.due })
  return t
}
export async function seed() {
  if ((await all('user')).length) {
    check(!!(await get('meta', 'mode'))?.demo === cfg.demo, '体验数据与正式数据必须使用不同 DATA_DIR')
    return
  }
  await put('meta', { id: 'mode', demo: cfg.demo })
  if (!cfg.demo) return
  const roster = [
    ['林知远', '项目管理', '林工'],
    ['李明远', '采购部', '李工'],
    ['陈思雨', '电气设计', '陈工'],
    ['张凯', '机械设计', '张工'],
    ['王晓宁', '研发部', '王工'],
    ['周悦', '产品部', '周工'],
  ]
  for (const [i, [name, department, alias]] of roster.entries())
    await put('user', { id: 'u' + i, name, department, aliases: [alias], admin: i === 0 })
  const start = (n, h) => Date.parse(plus(day(), n) + 'T' + h + ':00+08:00')
  async function example(title, project_id, d, h, participants, text, published = false) {
    const m = await create(
      {
        title,
        project_id,
        participants,
        start: start(d, h),
        agenda: '同步项目进度，明确交付时间和下一步安排。',
      },
      'u0',
    )
    m.example = true
    if (!text) return await update(m)
    m.rows = parseText(text)
    m.ended = m.start + 3300000
    m.status = 'review'
    m.expires = now() + cfg.days * 86400000
    Object.assign(m, rules(m.rows, day(m.start), await people()))
    await update(m)
    if (published) await review(m, m, true)
  }
  await example(
    '测试台架项目周会',
    '电机测试台架',
    -5,
    '10:00',
    ['u1', 'u2', 'u3'],
    '[02:10] 林知远：决定沿用现有台架，减少交付风险。\n[04:26] 李明远：李工明天负责确认变频器到货时间。\n[12:18] 林知远：林工下周五提交项目验收计划。',
    true,
  )
  await example(
    '系统集成方案评审',
    '控制系统升级',
    -3,
    '14:00',
    ['u2', 'u4', 'u5'],
    '[01:28] 陈思雨：决定采用分阶段联调，降低切换风险。\n[12:00] 林知远：林工下周三负责整理联调清单。\n[14:42] 林知远：陈工下周五提交接口清单。',
    true,
  )
  await example(
    '变频器采购进度协调会',
    '电机测试台架',
    -1,
    '15:30',
    ['u1', 'u2', 'u3'],
    '[00:20] 林知远：上次的采购到货时间有消息吗？\n[02:18] 李明远：供应商反馈下周三可以到货。\n[03:46] 林知远：决定提前启动电气设计，缩短整体交付周期。\n[06:12] 林知远：李工下周一提供变频器参数表。\n[08:32] 陈思雨：陈工下周三完成电气图纸初稿。\n[11:26] 张凯：现场安装窗口还没定。',
  )
  await example('交付里程碑同步会', '电机测试台架', 1, '10:00', ['u1', 'u2', 'u3', 'u4'])
  await example('产品体验设计评审', '控制系统升级', 1, '14:30', ['u4', 'u5'])
  await example('研发团队周会', '日常协作', 2, '09:30', ['u3', 'u4', 'u5'])
}
