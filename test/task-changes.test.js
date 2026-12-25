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

async function request(url, body, auth = '', expected = 200) {
  const r = await fetch(base + '/api/' + url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie: auth, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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

async function createMeeting(title, auth = host) {
  return (await request('meetings', { title, project_id: 'F404', participants: ['u1'] }, auth)).id
}

async function flushNotices() {
  while (await tick('notice')) {}
}

test('F404 · 更正先提案，批准后原子应用并留下逐接收人通知回执', async () => {
  const first = await createMeeting('初次派发')
  const firstDraft = await draft(first, '李工明天提交清单。')
  await request('meetings/' + first + '/publish', firstDraft, host)
  const task = all('task').find((t) => t.mid === first)
  assert.ok(task)
  assert.equal(task.history.length, 1)
  const initialDelivery = all('task_delivery').filter((d) => d.taskId === task.id)
  assert.equal(initialDelivery.length, 2)

  const second = await createMeeting('更正会议')
  const secondDraft = await draft(second, '李工后天提交新清单。')
  secondDraft.items[0].target = task.id
  await request('meetings/' + second + '/publish', secondDraft, host)

  const pending = all('task_proposal').find((p) => p.meetingId === second)
  assert.ok(pending)
  assert.equal(pending.status, 'pending')
  assert.equal(get('task', task.id).due, task.due)
  assert.equal(get('task', task.id).mid, first)

  const workspace = await request('workspace', undefined, host)
  assert.equal(workspace.taskChanges.find((p) => p.id === pending.id).canApprove, true)
  await request('task-changes/' + pending.id + '/approve', {}, host)
  await flushNotices()

  const applied = get('task', task.id)
  assert.equal(applied.mid, second)
  assert.equal(applied.history.length, 2)
  assert.equal(get('task_proposal', pending.id).status, 'applied')
  assert.equal(get('meeting', second).items[0].taskChange.status, 'applied')
  const changeDeliveries = all('task_delivery').filter((d) => d.proposalId === pending.id)
  assert.equal(changeDeliveries.length, 2)
  const memberWorkspace = await request('workspace', undefined, member)
  const notice = memberWorkspace.notices.find((n) => n.task === task.id && /更正已生效/.test(n.title))
  assert.ok(notice)
  await request('seen', { id: notice.id }, member)
  assert.equal(get('task_delivery', notice.deliveryId).status, 'acknowledged')
  const failed = changeDeliveries.find((d) => d.recipient === 'u0')
  await put('task_delivery', { ...failed, status: 'failed', lastError: '模拟通知失败' })
  await request('task-deliveries/' + failed.id + '/retry', {}, host)
  await flushNotices()
  assert.equal(get('task_delivery', failed.id).status, 'sent')
})

test('F404 · 建议取消默认不影响任务，只有批准后才取消', async () => {
  const first = await createMeeting('取消来源')
  const firstDraft = await draft(first, '李工明天提交取消测试清单。')
  await request('meetings/' + first + '/publish', firstDraft, host)
  const task = all('task').find((t) => t.mid === first)
  const second = await createMeeting('取消建议')
  const secondDraft = await draft(second, '本次只记录背景，不创建新的执行任务。')
  secondDraft.items = secondDraft.items.filter((i) => i.kind !== 'task')
  secondDraft.taskChanges = [{ taskId: task.id, action: 'cancel', reason: '本次计划已合并' }]
  await request('meetings/' + second + '/publish', secondDraft, host)
  const proposal = all('task_proposal').find((p) => p.meetingId === second)
  assert.equal(get('task', task.id).status, 'pending')
  await request('task-changes/' + proposal.id + '/approve', {}, host)
  await flushNotices()
  assert.equal(get('task', task.id).status, 'cancelled')
})

test('F404 · 驳回更正保留原值并写入来源会议状态', async () => {
  const first = await createMeeting('驳回来源')
  const firstDraft = await draft(first, '李工明天提交驳回测试清单。')
  await request('meetings/' + first + '/publish', firstDraft, host)
  const task = all('task').find((t) => t.mid === first)
  const second = await createMeeting('驳回更正')
  const secondDraft = await draft(second, '李工后天提交驳回测试清单。')
  secondDraft.items[0].target = task.id
  await request('meetings/' + second + '/publish', secondDraft, host)
  const proposal = all('task_proposal').find((p) => p.meetingId === second)
  await request('task-changes/' + proposal.id + '/reject', { reason: '仍按原计划执行' }, host)
  assert.equal(get('task', task.id).mid, first)
  assert.equal(get('task', task.id).history.length, 1)
  assert.equal(get('meeting', second).items[0].taskChange.status, 'rejected')
})
