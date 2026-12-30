import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'

fs.mkdirSync('.cache', { recursive: true })
process.env.DATA_DIR = fs.mkdtempSync(path.resolve('.cache/task-changes-'))
Object.assign(process.env, {
  DEMO: 'true',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
})
const { app } = await import('../server/api.js')
const { db, all, get, put } = await import('../server/db.js')
const { seed } = await import('../server/domain.js')
const { tick } = await import('../server/jobs.js')
await seed()
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
after(() => {
  server.close()
  db.close()
})

async function request(url, body, auth = '', expected = 200, headers = {}) {
  const r = await fetch(base + '/api/' + url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      cookie: auth,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await r.json()
  assert.equal(r.status, expected, url + ' ' + (result.error || ''))
  return result
}

const login = async (uid) => {
  const r = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid }),
  })
  return r.headers.get('set-cookie').split(';')[0]
}
const host = await login('u0')
const member = await login('u1')

async function draft(mid, text, auth = host) {
  await request('meetings/' + mid + '/import', { text, consent: true }, auth)
  assert.ok(await tick('media'))
  return request('meetings/' + mid, undefined, auth)
}

async function createMeeting(title, auth = host, participants = ['u1']) {
  return (await request('meetings', { title, project_id: 'F404', participants }, auth)).id
}

test('F404-A · 发布预览展示执行人/日期/原文/待确认项，且幂等发布不重复建单', async () => {
  const mid = await createMeeting('幂等与预览验证')
  const d = await draft(
    mid,
    '[01:10] 林知远：李工明天提交接口清单。\n[02:05] 林知远：现场环境待确认。\n[03:00] 林知远：安排补充压测方案。',
  )
  const missingTask = d.items.find((i) => i.kind === 'task' && (!i.owner || !i.due))
  assert.ok(missingTask)
  // Missing owner/due fails publish while preserving draft for retry
  await request('meetings/' + mid + '/publish', d, host, 400)
  assert.equal(get('meeting', mid).status, 'review')
  assert.equal(all('task').filter((t) => t.mid === mid).length, 0)

  // Defer the unconfirmed task and preview before publishing
  missingTask.state = 'hold'
  const preview = await request('meetings/' + mid + '/publish-preview', { items: d.items, taskChanges: [] }, host)
  assert.equal(preview.create.length, 1)
  assert.equal(preview.create[0].owner, 'u1')
  assert.ok(preview.create[0].due)
  assert.equal(preview.create[0].evidence.length, 1)
  assert.match(preview.create[0].evidence[0].text, /接口清单/)
  assert.ok(preview.deferred.some((x) => x.itemId === missingTask.id))
  assert.ok(preview.deferred.some((x) => x.kind === 'question'))

  const key = 'pub-key-1'
  const firstPub = await request('meetings/' + mid + '/publish', d, host, 200, { 'Idempotency-Key': key })
  assert.equal(firstPub.idempotent, undefined)
  const secondPub = await request('meetings/' + mid + '/publish', d, host, 200, { 'Idempotency-Key': key })
  assert.equal(secondPub.idempotent, true)
  assert.equal(secondPub.rev, firstPub.rev)
  await request(
    'meetings/' + mid + '/publish',
    { ...d, summary: d.summary + ' 修改' },
    host,
    409,
    { 'Idempotency-Key': key },
  )

  const created = all('task').filter((t) => t.mid === mid)
  assert.equal(created.length, 1)
  assert.equal(created[0].origin?.mid, mid)
  assert.ok(created[0].evidenceRefs?.length >= 1)
  assert.equal(created[0].history[0].source, 'meeting')
  assert.equal(created[0].history[0].revision, 1)
})

test('F404-B · 执行人反馈写入版本与来源，旧版本被拒，失败通知可由分派人只补失败项', async () => {
  const mid = await createMeeting('反馈与回执同步')
  const d = await draft(mid, '李工明天提交同步清单。')
  await request('meetings/' + mid + '/publish', d, host)
  const task = all('task').find((t) => t.mid === mid)
  assert.ok(task)

  // Assignee submits progress feedback
  const updated = await request(
    'tasks/' + task.id,
    { status: 'doing', note: '已开始整理清单', revision: 1 },
    member,
  )
  assert.equal(updated.status, 'doing')
  assert.equal(updated.revision, 2)
  assert.equal(updated.history[1].source, 'web')
  assert.equal(updated.history[1].revision, 2)

  // Stale revision cannot overwrite newer feedback
  await request('tasks/' + task.id, { status: 'done', note: '过期提交', revision: 1 }, member, 409)

  // Unified effective state across workspace & single-task detail
  const detail = await request('tasks/' + task.id, undefined, host)
  const memberWorkspace = await request('workspace', undefined, member)
  assert.equal(detail.status, 'doing')
  assert.equal(memberWorkspace.tasks.find((t) => t.id === task.id).status, 'doing')
  assert.ok(detail.deliveries.length >= 2)

  // Simulate one recipient's delivery failure while another stays sent
  const rev2Deliveries = all('task_delivery').filter((x) => x.taskId === task.id && x.revision === 2)
  const targetFail = rev2Deliveries.find((x) => x.recipient === 'u1')
  const staySent = rev2Deliveries.find((x) => x.recipient === 'u0')
  assert.ok(targetFail && staySent)
  await put('task_delivery', { ...targetFail, status: 'failed', lastError: '模拟发送通道异常' })

  // Batch retry by dispatcher only retries failed deliveries and does not duplicate tasks or sent deliveries
  const taskCountBefore = all('task').length
  const retryRes = await request('tasks/' + task.id + '/retry-deliveries', {}, host)
  assert.equal(retryRes.retried, 1)
  assert.ok(retryRes.skipped >= 1)
  assert.equal(all('task').length, taskCountBefore)
  assert.equal(get('task_delivery', targetFail.id).status, 'sent')
  assert.equal(get('task_delivery', targetFail.id).attempts, 2)
  assert.equal(get('task_delivery', staySent.id).attempts, 1)
})

test('F404-C & A45 · 更正提案跨主持人审批、驳回后重开审批、回执确认与任务取消后重开', async () => {
  const first = await createMeeting('初次派发A45')
  const firstDraft = await draft(first, '李工明天提交A45清单。')
  await request('meetings/' + first + '/publish', firstDraft, host)
  const task = all('task').find((t) => t.mid === first)
  assert.ok(task)

  // Another meeting hosted by member proposes changing host's task
  const second = await createMeeting('跨主持人更正会议', member, ['u0'])
  const secondDraft = await draft(second, '李工后天提交A45修订清单。', member)
  secondDraft.items[0].target = task.id
  await request('meetings/' + second + '/publish', secondDraft, member)

  const proposal = all('task_proposal').find((p) => p.meetingId === second)
  assert.ok(proposal)
  assert.equal(proposal.proposer, 'u1')
  assert.equal(proposal.approver, 'u0')
  assert.equal(proposal.status, 'pending')
  // Unapproved proposal leaves original task unchanged
  assert.equal(get('task', task.id).due, task.due)
  assert.equal(get('task', task.id).mid, first)

  // Proposer cannot self-approve
  await request('task-changes/' + proposal.id + '/approve', {}, member, 403)

  // Approver rejects first -> original value still intact
  await request('task-changes/' + proposal.id + '/reject', { reason: '先按原排期核对' }, host)
  assert.equal(get('task_proposal', proposal.id).status, 'rejected')
  assert.equal(get('meeting', second).items[0].taskChange.status, 'rejected')
  assert.equal(get('task', task.id).due, task.due)

  // Reopen rejected proposal before final approval -> still does not mutate task until approved
  await request('task-changes/' + proposal.id + '/reopen', { reason: '补充客户确认邮件，重新提审' }, member)
  assert.equal(get('task_proposal', proposal.id).status, 'pending')
  assert.equal(get('task_proposal', proposal.id).reopenHistory.length, 1)
  assert.equal(get('task', task.id).due, task.due)

  // Approver approves reopened proposal -> updates original task in place with audit & receipts
  await request('task-changes/' + proposal.id + '/approve', { reason: '确认延期' }, host)
  const applied = get('task', task.id)
  assert.equal(applied.mid, second)
  assert.equal(applied.history.length, 2)
  assert.equal(applied.history[1].source, 'proposal')
  assert.equal(get('task_proposal', proposal.id).status, 'applied')
  assert.equal(get('meeting', second).items[0].taskChange.status, 'applied')

  // Recipient reads notice -> delivery receipt becomes acknowledged
  const memberWs = await request('workspace', undefined, member)
  const notice = memberWs.notices.find((n) => n.task === task.id && /更正已生效/.test(n.title))
  assert.ok(notice)
  await request('seen', { id: notice.id }, member)
  assert.equal(get('task_delivery', notice.deliveryId).status, 'acknowledged')

  // Task detail exposes proposals (with approver/reason) and delivery receipts
  const detail = await request('tasks/' + task.id, undefined, host)
  assert.equal(detail.proposals.length, 1)
  assert.equal(detail.proposals[0].decidedBy, 'u0')
  assert.equal(detail.proposals[0].decisionReason, '确认延期')
  assert.ok(detail.deliveries.some((d) => d.id === notice.deliveryId && d.status === 'acknowledged'))

  // Omitting task in a new meeting leaves it active by default unless cancel proposal is approved
  const third = await createMeeting('省略不自动取消')
  const thirdDraft = await draft(third, '本次只同步背景。')
  thirdDraft.items = thirdDraft.items.filter((i) => i.kind !== 'task')
  await request('meetings/' + third + '/publish', thirdDraft, host)
  assert.equal(get('task', task.id).status, 'pending')

  // Submit explicit cancel proposal -> pending keeps active -> approved cancels task
  const fourth = await createMeeting('取消建议会议')
  const fourthDraft = await draft(fourth, '本次决定合并该任务。')
  fourthDraft.items = fourthDraft.items.filter((i) => i.kind !== 'task')
  fourthDraft.taskChanges = [{ taskId: task.id, action: 'cancel', reason: '任务已合并' }]
  await request('meetings/' + fourth + '/publish', fourthDraft, host)
  const cancelProp = all('task_proposal').find((p) => p.meetingId === fourth)
  assert.equal(get('task', task.id).status, 'pending')
  await request('task-changes/' + cancelProp.id + '/approve', { reason: '同意取消' }, host)
  assert.equal(get('task', task.id).status, 'cancelled')

  // Plain status change on cancelled task still rejected (409), explicit reopen restores task with history
  await request('tasks/' + task.id, { status: 'doing' }, host, 409)
  await request('tasks/' + task.id, { status: 'pending', note: '越权重开', reopen: true }, member, 403)
  const reopened = await request(
    'tasks/' + task.id,
    { status: 'pending', note: '客户恢复需求，重新打开执行', reopen: true, revision: get('task', task.id).history.length },
    host,
  )
  assert.equal(reopened.status, 'pending')
  assert.equal(reopened.history.at(-1).action, '重新打开任务')
  assert.equal(reopened.history.at(-1).oldStatus, 'cancelled')
})
