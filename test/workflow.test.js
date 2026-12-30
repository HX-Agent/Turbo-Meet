import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

fs.mkdirSync('.cache', { recursive: true })
process.env.DATA_DIR = fs.mkdtempSync(path.resolve('.cache/test-'))
Object.assign(process.env, {
  DEMO: 'true',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
})
const { app } = await import('../server/api.js')
const { cfg, hasASR, media } = await import('../server/config.ts')
const { wav, transcribe } = await import('../server/audio.ts')
const { get, all, now, put, db, hash, enqueue } = await import('../server/db.js')
const { seed } = await import('../server/domain.js')
const { tick, sweep, remindTasks } = await import('../server/jobs.js')
const { day, due, rules, parseText } = await import('../server/extract.ts')
const { structuredSummarySchema } = await import('../server/structured-summary.ts')
await seed()
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
after(() => {
  server.close()
  db.close()
})
async function request(url, body, auth = '', expected = 200, extra = {}) {
  const headers = auth.startsWith('Bearer') ? { authorization: auth } : { cookie: auth }
  const isForm = body instanceof FormData
  const r = await fetch(base + '/api/' + url, {
    headers: { ...headers, ...extra, ...(isForm ? {} : { 'Content-Type': 'application/json' }) },
    method: body === undefined ? 'GET' : 'POST',
    body: isForm ? body : JSON.stringify(body),
  })
  const result = await r.json()
  assert.equal(r.status, expected, url + ' ' + (result.error || ''))
  return url === 'login' ? r.headers.get('set-cookie').split(';')[0] : result
}
const u = await request('login', { uid: 'u0' }),
  member = await request('login', { uid: 'u1' }),
  other = await request('login', { uid: 'u5' })
const host = async (url, body, status) => request(url, body, u, status)
const make = async (project_id, participants = ['u1']) =>
  (await host('meetings', { title: '验证项目', project_id, participants })).id
async function draft(mid, text) {
  const key = 'meetings/' + mid
  await host(key + '/import', { text, consent: true })
  assert.ok(await tick('media'))
  return await host(key)
}
test('音频边界 · WAV 头字段稳定', () => {
  const header = wav(3200)
  assert.equal(header.length, 44)
  assert.equal(header.toString('ascii', 0, 4), 'RIFF')
  assert.equal(header.toString('ascii', 8, 12), 'WAVE')
  assert.equal(header.readUInt32LE(40), 3200)
})
test('音频边界 · 本地模型缺失时明确报错', { skip: hasASR() }, async () => {
  await assert.rejects(transcribe({ id: 'missing', offset: 0, speaker: '未知' }), /缺少本地中文转写模型/)
})
test('V1.4 否定、待议及明确意见不进入决策，目的、议题和观点可追溯', () => {
  for (const text of [
    '我们还没有决定是否采用方案A',
    '这只是建议，还没有做决定',
    '建议下周再讨论',
    '尚未做出决定',
    '先讨论后再决定',
    '是否同意采用方案A？',
    '还没决定',
    '听说领导已经决定采用A',
  ]) {
    const out = rules(parseText(text), day(), [])
    assert.equal(out.items.length, 1, text)
    assert.equal(out.items[0].kind, 'question', text)
  }
  const rows = parseText(
    '会议目的：解决冲突。\n议题：生产排程。\n张三：我建议延后采购。\n李四：决定采用方案A，因为预算充足。',
  )
  const draft = rules(rows, day(), [])
  assert.deepEqual(
    draft.items.map((x) => x.kind),
    ['purpose', 'topic', 'viewpoint', 'decision'],
  )
  assert.equal(rows[2].speaker, '张三')
  assert.deepEqual(
    draft.items.map((x) => x.refs[0]),
    rows.map((x) => x.id),
  )
})
test('V1.4 业务签认独立于发布，伪造字段、越权、过期、并发重放被拦截', async () => {
  const project = 'sign-test'
  cfg.approvers.set(project, ['u1', 'u5'])
  const mid = await make(project)
  const url = 'meetings/' + mid
  const d = await draft(
    mid,
    '会议目的：解决冲突。\n议题：生产排程。\n张三：我建议延后采购。\n李四：决定采用方案A，因为预算充足。',
  )
  const i = d.items.find((x) => x.kind === 'decision')
  const refs = i.refs
  i.refs = []
  i.manual = true
  await host(url + '/publish', d, 400)
  i.refs = refs
  i.confirmation = { by: 'u0' }
  const { rev } = await host(url + '/publish', d)
  const path = url + '/sign-decision'
  const body = { confirm: true, rev, item_id: i.id }
  const published = await request(url, undefined, member)
  assert.equal(published.items.find((x) => x.id === i.id).confirmation, undefined)
  assert.equal(published.permissions.sign, true)
  await host(path, body, 403)
  await request(path, body, other, 404)
  await request(path, { ...body, confirm: false }, member, 400)
  const agent = await (await import('../server/db.js')).userToken('u1', 'agent')
  await request(path, body, 'Bearer ' + agent, 403)
  await request(path, body, member)
  await request(path, body, member, 409)
  const done = await host(url)
  assert.equal(done.items.find((x) => x.id === i.id).confirmation.by, 'u1')
  assert.equal(done.audit.filter((x) => x.action === '签认正式决策').length, 1)
  const raw = get('meeting', mid)
  raw.expires = now() - 1
  await put('meeting', raw)
  await request(path, { ...body, rev: done.rev }, member, 403)
  await sweep()
  const expired = await host(url)
  const archived = expired.items.find((x) => x.id === i.id)
  assert.deepEqual(archived.refs, [])
  assert.equal(archived.expiredEvidenceCount, 1)
  assert.equal(archived.confirmation.by, 'u1')
  assert.equal(expired.permissions.sign, undefined)
  cfg.approvers.delete(project)
})
test('V1.4 自动任务强制证据、手工来源、按期限去重提醒、取消后停止', async () => {
  const mid = await make('reminder-test')
  const url = 'meetings/' + mid
  const d = await draft(mid, '李工明天提交会议记录。')
  const task = d.items[0]
  assert.equal(task.kind, 'task')
  const refs = task.refs
  task.refs = []
  task.manual = true
  await host(url + '/publish', d, 400)
  task.refs = refs
  d.items.push({ kind: 'fact', id: 'man', title: '人工补充信息', refs: [], manual: true, enteredBy: 'u5' })
  await host(url + '/publish', d)
  const result = await host(url)
  assert.equal(result.items.find((i) => i.id === 'man').enteredBy, 'u0')
  const t = all('task').find((t) => t.mid === mid)
  assert.deepEqual(t.origin, { mid, item_id: task.id })
  const count = () =>
    all('notice').filter((n) => n.task === t.id && /明天到期|今天到期|已逾期/.test(n.title)).length
  await Promise.all([remindTasks(), remindTasks()])
  assert.equal(count(), 1)
  await remindTasks(t.due)
  assert.equal(count(), 2)
  const target = 'tasks/' + t.id
  await request(target, { status: 'cancelled', note: '取消' }, member, 403)
  await host(target, { status: 'cancelled' }, 400)
  await host(target, { status: 'cancelled', note: '业务终止' })
  await host(target, { status: 'doing' }, 409)
  await remindTasks('2030-01-01')
  assert.equal(count(), 2)
})
test('V1.4 在线区间合并、会议边界、缺失记录、访客及机器人隔离', async () => {
  const { aggregateAttendance, sampleAttendance } = await import('../server/attendance.js')
  const min = 60000
  const from = now()
  const row = (subject_id, a, b) => ({ subject_id, joined_ms: from + a * min, left_ms: from + b * min })
  const result = aggregateAttendance(
    [
      row('a', -5, 40),
      row('a', 30, 65),
      row('b', 2, 32),
      row('c', 10, 25),
      row('guest-x', 0, 60),
      row('rec-x', 1, 5),
    ],
    from,
    from + 60 * min,
  )
  assert.equal(result.ms, 105 * min)
  assert.equal(result.members.length, 3)
  assert.equal(result.guestConnections, 1)
  const mid = await make('sample')
  const { ParticipantInfo_State } = await import('livekit-server-sdk')
  const p = { sid: 'sid', identity: 'u1', joinedAtMs: from, state: ParticipantInfo_State.ACTIVE }
  await sampleAttendance(mid, [p], from + min)
  await sampleAttendance(mid, [p], from + min * 2)
  const data = db.prepare('SELECT * FROM attendance_sessions WHERE meeting_id=?').all(mid)
  assert.equal(data.length, 1)
  const partial = aggregateAttendance(data, from, from + 30 * min)
  assert.equal(partial.ms, 2 * min)
  assert.equal(partial.incomplete, 1)
  const raw = get('meeting', mid)
  raw.expires = now() - 1
  await put('meeting', raw)
  await sweep()
  assert.equal(db.prepare('SELECT count(*) AS c FROM attendance_sessions WHERE meeting_id=?').get(mid).c, 0)
})
test('跨会跟踪 · 三场会议、成员交集、候选提示、任务更新、签认替代和纠错', async () => {
  const project = 'memory-test'
  cfg.approvers.set(project, ['u1'])
  const view = (auth = u, mid = '') => request('issues?project=' + project + '&mid=' + mid, undefined, auth)
  const write = (data, auth = u, code = 200) => request('issues', { project, ...data }, auth, code)
  const makeRecord = async (text, participants, who = u, tag = project, change = () => {}) => {
    const { id } = await request('meetings', { project_id: tag, title: '排产协调', participants }, who)
    const key = 'meetings/' + id
    await request(key + '/import', { text, consent: true }, who)
    assert.ok(await tick('media'))
    const d = await request(key, undefined, who)
    change(d)
    await request(key + '/publish', d, who)
    return await request(key, undefined, who)
  }
  const a = await makeRecord('试验排产是否要延期？', ['u1', 'u5'])
  const issue = { mid: a.id, item: a.items[0].id }
  const b = await makeRecord(
    '决定试验排产改到周一。李工明天提交试验排产计划。事实：绝不展示。',
    ['u1', 'u5'],
    u,
    project,
    (d) => (d.items.at(-1).state = 'hold'),
  )
  const c = await makeRecord('决定试验排产改到周二。', ['u0'], member)
  const prior = await request('meetings/' + c.id + '/agent/ask', { question: '上次会议决定了什么' }, member)
  assert.match(prior.text, /待签认.*周一/)
  assert.doesNotMatch(prior.text, /周二/)
  const link = (m, i = 0) => ({ action: 'link', issue, source: { mid: m.id, item: m.items[i].id } })
  const sign = async (m) =>
    request(
      'meetings/' + m.id + '/sign-decision',
      { rev: m.rev, item_id: m.items[0].id, confirm: true },
      member,
    )
  assert.ok((await view(u, b.id))[0].candidates.includes(b.items[0].id))
  assert.equal((await view())[0].updates.length, 0)
  await write(link(b), member, 403)
  await write(link(b, 2), u, 404)
  const foreign = await makeRecord('决定试验排产改到周四。', ['u1'], u, 'unrelated')
  await write(link(foreign), u, 404)
  await write(link(b))
  await write(link(b), u, 409)
  await write(link(b, 1))
  await write(link(c), member)
  const [r] = await view()
  assert.equal(r.count, 3)
  assert.ok(r.updates.find((i) => i.task)?.task.owner === 'u1')
  assert.doesNotMatch(JSON.stringify(r), /绝不展示/)
  const old = r.updates.find((e) => e.mid === b.id && e.kind === 'decision')
  const next = r.updates.find((e) => e.mid === c.id)
  const replace = { action: 'replace', link: next.link, previous: old.link }
  await write(replace, member, 409)
  await sign(b)
  await sign(c)
  await write(replace, u, 403)
  await write(replace, member)
  await write(replace, member, 409)
  await write({ action: 'unlink', link: old.link }, u, 409)
  const [changed] = await view()
  assert.equal(changed.updates.find((e) => e.link === old.link).replacedBy, next.link)
  const [limited] = await view(other)
  assert.equal(limited.count, 2)
  assert.doesNotMatch(JSON.stringify(limited), /周二|replacedBy|绝不展示/)
  assert.ok(!JSON.stringify(limited).includes(c.id))
  const ask = await host('meetings/' + a.id + '/agent/ask', { question: '决策变化' })
  assert.match(ask.text, /已被替代/)
  assert.ok(ask.sources.some((s) => s.mid === c.id))
  const version = changed.updates.find((e) => e.link === next.link).change.event
  await write({ ...replace, action: 'undo', event: version }, member)
  await write({ ...replace, action: 'undo', event: version }, member, 409)
  await write({ action: 'unlink', link: next.link }, member)
  const task = all('task').find((t) => t.mid === b.id)
  const correctionMeeting = await makeRecord(
    '李工后天提交试验排产计划。',
    ['u1'],
    u,
    project,
    (d) => (d.items[0].target = task.id),
  )
  const correction = all('task_proposal').find((p) => p.meetingId === correctionMeeting.id)
  assert.ok(correction)
  await host('task-changes/' + correction.id + '/approve', {})
  const taskAnswer = await host('meetings/' + a.id + '/agent/ask', { question: '历史任务' })
  assert.match(taskAnswer.text, /待接收/)
  const [updated] = await view()
  assert.equal(updated.updates.filter((e) => e.sameTask).length, 1)
  assert.ok(updated.updates.filter((e) => e.task).every((e) => e.task.id === task.id))
  const path = 'meetings/' + a.id + '/resolve'
  await host(path, { item_id: issue.item, rev: a.rev, reason: '已处理' })
  const closed = (await view())[0]
  assert.equal(closed.resolution.reason, '已处理')
  await host(path, { item_id: issue.item, rev: a.rev, reopen: true, reason: '复发' }, 409)
  await host(path, { item_id: issue.item, rev: closed.rev, reopen: true, reason: '复发' })
  assert.deepEqual(
    (await view())[0].history.map((h) => h.action),
    ['close', 'reopen'],
  )
  const d = await makeRecord(
    '李工下周五提交试验排产计划。',
    ['u1', 'u5'],
    u,
    project,
    (d) => (d.items[0].target = task.id),
  )
  const priorMeeting = get('meeting', b.id)
  priorMeeting.blocked.push('u5')
  await put('meeting', priorMeeting)
  const laterCorrection = all('task_proposal').find((p) => p.meetingId === d.id)
  assert.ok(laterCorrection)
  await host('task-changes/' + laterCorrection.id + '/approve', {})
  const dto = (await request('tasks', undefined, other)).find((t) => t.mid === d.id)
  assert.equal(dto.origin, undefined)
  assert.ok(dto.revision > dto.history.length)
  assert.equal(dto.history.length, 1)
  assert.ok(!JSON.stringify(dto).includes(b.id))
  assert.equal((await view(other))[0].count, 1)
  const agent = await (await import('../server/db.js')).userToken('u5', 'agent')
  await request('issues?project=' + project, undefined, 'Bearer ' + agent, 403)
  cfg.approvers.delete(project)
})
const { dates, runReports } = await import('../server/reports.js')
test('项目报告 · 北京时间自然周、跨年季报、闰年与无效周期', async () => {
  assert.deepEqual(dates('week', '2025-01-05'), {
    start: '2024-12-30',
    previous: '2024-12-23',
    next: '2025-01-06',
  })
  assert.deepEqual(dates('month', '2024-02-29'), {
    start: '2024-02-01',
    previous: '2024-01-01',
    next: '2024-03-01',
  })
  assert.deepEqual(dates('quarter', '2025-12-31'), {
    start: '2025-10-01',
    previous: '2025-07-01',
    next: '2026-01-01',
  })
  await host('reports?date=2025-02-29&period=month&project=demo', undefined, 400)
  await host('reports?date=2025-02-28&period=year&project=demo', undefined, 400)
})
async function reportMeeting(project_id, start, title, text = '排产能否按期完成？', adjust = () => {}) {
  const { id } = await host('meetings', { title, project_id, participants: ['u1'], start })
  const d = await draft(id, text)
  adjust(d)
  await host('meetings/' + id + '/publish', d)
  return get('meeting', id)
}
test('项目报告 · 实际区间分摊、去重、缺失数据、到期清理与汇总权限', async () => {
  const start = Date.parse('2024-02-29T23:30:00+08:00'),
    min = 60000
  const m = await reportMeeting('effort', start, '试验排产协调')
  m.started = start
  m.ended = start + 60 * min
  await put('meeting', m)
  for (const [sid, uid, a, b] of [
    ['a', 'u0', 0, 48],
    ['b', 'u0', 24, 60],
    ['c', 'u1', 5, 35],
    ['d', 'u2', 45, 60],
    ['e', 'guest-test', 0, 60],
    ['f', 'rec-a', 0, 60],
  ]) {
    db.prepare(
      'INSERT INTO attendance_sessions(meeting_id,sid,subject_id,joined_ms,left_ms) VALUES(?,?,?,?,?)',
    ).run(m.id, sid, uid, start + a * min, start + b * min)
  }
  await reportMeeting('effort', start + 120 * min, '部门例会')
  const url = 'reports?project=effort&period=month&date=2024-03-12'
  const { current, prior } = await host(url)
  assert.equal(prior.total.personMs, 55 * min)
  assert.equal(prior.total.people, 3)
  assert.equal(prior.total.avgPeople, 3)
  assert.equal(prior.total.avgDuration, 60 * min)
  assert.equal(current.total.avgPeople, null)
  assert.equal(current.total.avgDuration, null)
  assert.equal(current.total.personMs, 50 * min)
  assert.equal(current.total.duration, 30 * min)
  assert.equal(current.total.carried, 1)
  assert.equal(current.total.count, 1)
  assert.equal(current.total.covered, 1)
  assert.equal(current.categories['生产运营'].count, 0)
  assert.equal(current.categories['部门例会'].personMs, null)
  assert.equal(current.total.questions, 1)
  assert.equal((await request(url, undefined, member)).prior.total.personMs, null)
  await request(url, undefined, other, 404)
  m.expires = now() - 1
  await put('meeting', m)
  await sweep()
  assert.equal(db.prepare('select count(*) as n from attendance_sessions where meeting_id=?').get(m.id).n, 0)
  const totals = db.prepare('select totals from meeting_effort where meeting_id=?').get(m.id).totals
  assert.doesNotMatch(totals, /u0|u1|u2|guest|subject|sid/)
  assert.equal((await host(url)).current.total.personMs, 50 * min)
  assert.equal((await request(url, undefined, member)).current.total.personMs, null)
})
test('项目报告 · 周期提示需要三场同类同名会议，历史引用也校验来源权限', async () => {
  const project = 'cadence',
    date = '2025-06-16',
    period = 'week'
  const key = { project, date, period }
  const url = 'reports?' + new URLSearchParams(key)
  const publish = (d) => reportMeeting(project, Date.parse('2025-06-' + d + 'T09:00:00+08:00'), '组内周会')
  const first = await publish('02')
  await publish('09')
  await publish('16')
  const report = await request(url, undefined, member)
  assert.equal(report.current.rows[0].cadence.label, '疑似每周召开')
  assert.equal(report.current.rows[0].cadence.prior[0].mid, first.id)
  assert.equal(report.prior.rows[0].cadence, undefined)
  const snap = await request('reports/archive', key, member)
  first.blocked.push('u1')
  await put('meeting', first)
  await request(url + '&snapshot=' + snap.id, undefined, member, 404)
  assert.equal((await request(url, undefined, member)).current.rows[0].cadence, undefined)
})
test('项目报告 · 旧任务不重计、取消排除、重开、分类纠正、归档冻结和撤权', async () => {
  const project = 'report-check'
  const start = Date.parse('2025-03-05T10:00:00+08:00')
  const args = { project, period: 'month', date: '2025-03-05' }
  const url = 'reports?' + new URLSearchParams(args)
  const m = await reportMeeting(
    project,
    start,
    '质量分析',
    '是否更换设备？\n决定先排查。\n李工明天提交检修计划。\n陈工明天提交数据。',
  )
  const task = m.items.filter((i) => i.kind === 'task')
  assert.equal(task.length, 2)
  await reportMeeting(
    project,
    start + 86400000,
    '项目推进',
    '李工明天提交检修计划。',
    (d) => (d.items[0].target = task[0].task_id),
  )
  await host('tasks/' + task[0].task_id, { status: 'done' })
  await host('tasks/' + task[1].task_id, { status: 'cancelled', note: '取消' })
  const question = m.items.find((i) => i.kind === 'question')
  const key = 'meetings/' + m.id
  await host(key + '/resolve', { item_id: question.id, rev: m.rev, reason: '已排查' })
  const s = (await host(url)).current.total
  assert.equal(s.done, 1)
  assert.equal(s.tasks, 1)
  assert.equal(s.cancelled, 1)
  assert.equal(s.decisions, 0)
  assert.equal(s.pending, 1)
  assert.equal(s.closed, 1)
  const saved = await host('reports/archive', args)
  const otherSave = await request('reports/archive', args, member)
  const stored = db.prepare('select body from report_snapshots where id=?').get(saved.id).body
  assert.doesNotMatch(stored, /是否更换设备|提交检修计划|先排查|已排查/)
  await request(url + '&snapshot=' + saved.id, undefined, member, 404)
  const rev = get('meeting', m.id).rev
  await request(key + '/category', { category: '专项协调', rev }, member, 404)
  await host(key + '/category', { category: '专项协调', rev })
  await host(key + '/category', { category: null, rev }, 409)
  await host(key + '/resolve', {
    item_id: question.id,
    reopen: true,
    rev: get('meeting', m.id).rev,
    reason: '复发',
  })
  const revised = (await host(url)).current
  assert.equal(revised.total.closed, 0)
  assert.equal(revised.categories['专项协调'].count, 1)
  const frozen = await host(url + '&snapshot=' + saved.id)
  assert.equal(frozen.current.total.closed, 1)
  assert.equal(frozen.current.categories['质量分析'].count, 1)
  const updated = get('meeting', m.id)
  updated.blocked.push('u1')
  await put('meeting', updated)
  await request(url + '&snapshot=' + otherSave.id, undefined, member, 404)
  assert.equal((await request(url, undefined, member)).history.length, 0)
  const agent = await (await import('../server/db.js')).userToken('u0', 'agent')
  await request(url, undefined, 'Bearer ' + agent, 403)
})
test('项目报告 · 订阅按本人授权自动归档，重复执行不产生重复快照', async () => {
  const project = 'report-auto',
    period = 'month',
    date = day()
  await reportMeeting(project, now() - 1, '自动归档验收')
  const url = 'reports?' + new URLSearchParams({ project, period, date })
  await host('reports/subscribe', { project, period, enabled: true })
  const at = Date.parse(dates(period, date).next + 'T00:00:01+08:00')
  await Promise.all([runReports(at), runReports(at)])
  const result = await host(url)
  assert.equal(result.history.length, 1)
  assert.ok(result.history[0].auto)
  assert.equal((await request(url, undefined, member)).history.length, 0)
  await host('reports/subscribe', { project, period, enabled: false })
  assert.equal((await host(url)).subscriptions.length, 0)
})
test('F-401 · 结构化摘要带目的、问题状态、结果与遗留证据', async () => {
  const mid = await make('structured-summary')
  const structuredDraft = await draft(mid, '会议目的：确认交付范围。\n问题：接口是否仍待联调？\n决定采用方案A。')
  assert.equal(structuredDraft.structuredSummary.version, 1)
  assert.equal(structuredDraft.structuredSummary.purpose.text, '确认交付范围')
  assert.ok(structuredDraft.structuredSummary.problems.length >= 1)
  assert.ok(structuredDraft.structuredSummary.results.some((item) => item.kind === 'decision'))
  assert.ok(structuredDraft.structuredSummary.unresolved.length >= 1)
  assert.doesNotThrow(() => structuredSummarySchema.parse(structuredDraft.structuredSummary))
  const bad = structuredSummarySchema.parse(structuredDraft.structuredSummary)
  bad.purpose.refs = ['missing-evidence']
  await host('meetings/' + mid + '/draft', { ...structuredDraft, structuredSummary: bad }, 400)
  const idempotency = 'f401-publish-' + mid
  await request('meetings/' + mid + '/publish', structuredDraft, u, 200, { 'Idempotency-Key': idempotency })
  await request('meetings/' + mid + '/publish', structuredDraft, u, 200, { 'Idempotency-Key': idempotency })
})

test('日期、改口、取消、同名和否定', () => {
  assert.equal(due('下周三', '2026-12-14'), '2026-12-23')
  assert.equal(due('明天', '2026-12-31'), '2027-01-01')
  assert.equal(due('2026年2月30日', '2026-01-01'), '')
  const rows = parseText(
    '[00:05] 张工：张工周五交初稿。\n[01:06] 主持：改李工下周一交，张工看一下就行。\n[01:10] 主持：这期先不上导出，权限范围还没定。',
  )
  assert.equal(rows[1].at, 66)
  const { items } = rules(rows, '2026-12-14', all('user'))
  assert.equal(items.filter((i) => i.kind === 'task').length, 1)
  assert.equal(items[0].owner, 'u1')
  assert.equal(items[0].due, '2026-12-21')
  assert.equal(items[0].refs.length, 2)
  assert.equal(items[1].kind, 'decision')
  assert.equal(items[2].kind, 'question')
  const duplicate = [...all('user'), { id: 'uX', name: '李九', aliases: ['李工'] }]
  const out = rules(parseText('李工提交初稿。取消上一项。'), '2026-12-14', duplicate)
  assert.equal(out.items[0].owner, '')
  assert.equal(out.items[0].due, '')
  assert.equal(out.items[0].state, 'omit')
  assert.equal(parseText('WEBVTT\n\n1\n00:02:03.000 --> 00:02:04.000\n张工：通过')[0].at, 123)
})
test('F-402 · 待确认事项持久化、跨会议带入和人工转任务', async () => {
  const project = 'followup-test'
  const source = await make(project)
  const draftRecord = await draft(source, '问题：供应商接口是否还需要继续研究？')
  const question = draftRecord.items.find((item) => item.kind === 'question')
  assert.ok(question)
  await host('meetings/' + source + '/publish', draftRecord)
  assert.equal(all('task').filter((task) => task.origin?.followup_id).length, 0)

  const target = await make(project)
  const pending = await host('followups?project=' + project + '&mid=' + target)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].source.mid, source)
  assert.equal(pending[0].source.item, question.id)
  assert.equal(pending[0].status, 'pending')
  assert.equal(pending[0].evidence, true)
  const targetDetail = await host('meetings/' + target)
  assert.equal(targetDetail.pendingFollowups.length, 1)

  await request('meetings/' + target + '/followups/carry', { followup_id: pending[0].id }, member, 403)
  await host('meetings/' + target + '/followups/carry', { followup_id: pending[0].id })
  await host('meetings/' + target + '/followups/carry', { followup_id: pending[0].id })
  assert.equal(get('meeting', target).followups.length, 1)
  assert.equal(all('task').filter((task) => task.origin?.followup_id).length, 0)

  await request(
    'meetings/' + target + '/followups/' + encodeURIComponent(pending[0].id) + '/convert',
    { owner: 'u1', due: '2090-01-01' },
    member,
    403,
  )
  const task = await host(
    'meetings/' + target + '/followups/' + encodeURIComponent(pending[0].id) + '/convert',
    { owner: 'u1', due: '2090-01-01' },
  )
  assert.equal(task.origin.followup_id, pending[0].id)
  assert.equal(task.owner, 'u1')
  assert.equal(all('task').filter((item) => item.origin?.followup_id === pending[0].id).length, 1)
  const repeated = await host(
    'meetings/' + target + '/followups/' + encodeURIComponent(pending[0].id) + '/convert',
    { owner: 'u1', due: '2090-01-01' },
  )
  assert.equal(repeated.duplicate, true)
  assert.equal((await host('followups?project=' + project + '&mid=' + target)).length, 0)
})
test('创建幂等、成员权限、访客、草稿隔离、确认、更新原任务、完成与逾期', async () => {
  const input = { title: '周例会', participants: ['u1'], project_id: 'P100' }
  const create = () => request('meetings', input, u, 200, { 'Idempotency-Key': 'once' })
  const m = await create()
  assert.equal((await create()).id, m.id)
  const key = 'meetings/' + m.id
  await request(key, undefined, other, 404)
  await request(key, undefined, '', 401)
  await host(key + '/invite', { participants: ['u2', 'missing'] }, 400)
  assert.deepEqual((await host(key)).participants, ['u1'])
  const link = (await host(key + '/guest', {})).link
  const code = link.split('/').at(-1)
  const guest = await request('guest/' + m.id, { code })
  assert.equal(guest.rows, undefined)
  await host(key + '/guest', { revoke: true })
  await request('guest/' + m.id, { code }, '', 404)
  await request(key + '/rsvp', { choice: 'accepted' }, member)
  await host(key + '/import', { text: '机密示例' }, 400)
  const d = await draft(
    m.id,
    '[00:36] 林知远：李工下周三提交试点清单。\n林知远：张工负责跟进资料。\n林知远：决定采用机密示例。',
  )
  assert.equal(d.status, 'review')
  assert.equal(d.items.length, 3)
  assert.equal((await request(key, undefined, member)).rows.length, 0)
  assert.equal((await request('meetings?q=机密示例', undefined, member)).length, 0)
  await request(key + '/publish', d, member, 404)
  await host(key + '/publish', d, 400)
  assert.equal(all('task').filter((t) => t.mid === m.id).length, 0)
  d.items[1].state = 'hold'
  const rev = (await host(key + '/draft', d)).rev
  await host(key + '/publish', d, 409)
  d.rev = rev
  await host(key + '/publish', d)
  await host(key + '/publish', d, 409)
  assert.equal((await request(key, undefined, member)).items.length, 2)
  assert.equal((await request('meetings?q=机密示例', undefined, member)).length, 1)
  const t = all('task').find((t) => t.mid === m.id)
  assert.equal(t.owner, 'u1')
  await request('tasks/' + t.id, { status: 'doing' }, other, 403)
  await request('tasks/' + t.id, { status: 'doing' }, member)
  await request('tasks/' + t.id, { status: 'delay', due: '2028-01-01' }, member, 400)
  await request('tasks/' + t.id, { status: 'delay', due: '2090-01-01', note: '等待确认' }, member)
  const mid2 = await make('P100')
  const next = await draft(mid2, '李工周五提交试点清单。')
  assert.ok(next.items[0].candidates.includes(t.id))
  await host('meetings/' + mid2 + '/publish', next, 400)
  next.items[0].target = t.id
  await host('meetings/' + mid2 + '/publish', next)
  const correction = all('task_proposal').find((p) => p.meetingId === mid2)
  assert.ok(correction)
  await host('task-changes/' + correction.id + '/approve', {})
  assert.equal(all('task').filter((x) => x.project_id === 'P100').length, 1)
  assert.equal(get('task', t.id).history.length, 4)
  await request('tasks/' + t.id, { status: 'done', note: '已送达' }, member)
  assert.equal(get('task', t.id).status, 'done')
  const exp = get('meeting', m.id)
  exp.expires = now() - 100
  await put('meeting', exp)
  await sweep()
  assert.equal((await host(key)).rows.length, 0)
  assert.equal((await host(key)).versions.length, 0)
})
test('原文检索、通知已读和过期任务修改按权限处理', async () => {
  const mid = await make('检索回归')
  const d = await draft(mid, '李工明天提交回归报告。\n匹配串ZX3301。')
  const search = async (cookie) => (await request('meetings?q=zx3301', undefined, cookie)).map((m) => m.id)
  assert.deepEqual(await search(u), [mid])
  assert.deepEqual(await search(member), [])
  await host('meetings/' + mid + '/publish', d)
  assert.deepEqual(await search(member), [mid])
  assert.deepEqual(await search(other), [])
  const workspace = () => request('workspace', undefined, member)
  const n = (await workspace()).notices.find((n) => n.mid === mid)
  assert.equal(n.read, false)
  await request('seen', { id: n.id }, other)
  assert.equal((await workspace()).notices.find((a) => a.id === n.id).read, false)
  await request('seen', { id: n.id }, member)
  assert.equal((await workspace()).notices.find((a) => a.id === n.id).read, true)
  const t = (await workspace()).tasks.find((t) => t.mid === mid)
  const change = { status: 'doing', revision: t.history.length }
  await request('tasks/' + t.id, change, member)
  await request('tasks/' + t.id, { ...change, status: 'done' }, member, 409)
  await request('tasks/' + t.id, change, other, 403)
  assert.equal(get('task', t.id).status, 'doing')
})
test('音频上传、离线识别、回放和清理', { skip: !hasASR() || !fs.existsSync('.cache/0.wav') }, async () => {
  const mid = await make('audio')
  const f = new FormData()
  f.append('audio', new Blob([fs.readFileSync('.cache/0.wav')]), 'clip.wav')
  f.append('consent', 'true')
  await host('meetings/' + mid + '/import', f)
  await tick('media')
  const m = await host('meetings/' + mid)
  assert.equal(m.status, 'review')
  assert.match(m.rows[0].text, /研究/)
  const src = base + '/api/meetings/' + mid + '/audio/' + m.media[0].id
  const code = async (cookie) => (await fetch(src, { headers: { cookie, Range: 'bytes=0-1023' } })).status
  assert.equal(await code(member), 404)
  assert.equal(await code(u), 206)
  await host('meetings/' + mid + '/publish', { ...m, items: [] })
  assert.equal(await code(member), 206)
  assert.equal(await code(other), 404)
  const exp = get('meeting', mid)
  exp.expires = now() - 10
  await put('meeting', exp)
  await sweep()
  assert.equal(await code(u), 404)
  assert.ok(!fs.existsSync(path.join(media, m.media[0].id + '.wav')))
})
test('MCP stdio 协议、真实 API 调用、撤销和禁止 Agent 发布', async () => {
  const token = (await host('token', {})).token
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['server/mcp.js'],
        env: { AMEET_URL: base, AMEET_TOKEN: token },
      }),
    )
    assert.equal((await client.listTools()).tools.length, 10)
    const run = async (name, args) => {
      const r = await client.callTool({ name, arguments: args })
      assert.ok(!r.isError, r.content[0].text)
      return JSON.parse(r.content[0].text)
    }
    const m = await run('create_meeting', {
      title: 'MCP试点',
      participants: ['u1'],
      context: { phase: 3 },
    })
    await run('invite_participants', { meeting_id: m.id, participants: ['u2'] })
    assert.equal((await run('search_meetings', { q: 'MCP试点' }))[0].id, m.id)
    await request('meetings/' + m.id + '/publish', {}, 'Bearer ' + token, 403)
    await host('token', { revoke: true })
    await request('users', undefined, 'Bearer ' + token, 401)
  } finally {
    await client.close()
  }
})
test('模型兼容接口、签名事件、办公适配器写入超时对账、回读（本地模拟服务）', async () => {
  let writes = 0,
    task,
    notifications = 0
  const remote = createServer(async (req, res) => {
    let body = ''
    for await (const block of req) body += block
    if (req.url === '/llm') {
      const data = JSON.parse(JSON.parse(body).messages[1].content)
      return res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: '示例模型输出',
                  items: [
                    {
                      kind: 'task',
                      title: '发设备样本',
                      refs: [data.records[0].id],
                      owner: 'u1',
                      due: '2026-12-31',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      )
    }
    if (req.url === '/event') {
      if (createHmac('sha256', 'local').update(body).digest('hex') === req.headers['x-ameet-signature'])
        notifications++
      return res.end('ok')
    }
    if (req.method === 'PUT') {
      writes++
      task = { ...JSON.parse(body), external_id: 'T-01', status: 'doing' }
      res.statusCode = 503
      return res.end()
    }
    if (!task) res.statusCode = 404
    res.end(JSON.stringify(task || {}))
  })
  remote.listen(0, '127.0.0.1')
  await once(remote, 'listening')
  const local = 'http://127.0.0.1:' + remote.address().port
  Object.assign(cfg, {
    llm: local + '/llm',
    modelName: 'stub',
    taskApi: local,
    taskToken: 'local',
    hook: local + '/event',
    hookKey: 'local',
  })
  try {
    const { id } = await host('meetings', {
      title: '写入场景',
      project_id: 'Office',
      useAI: true,
      textModel: (await host('workspace')).config.models.llm.ref,
      participants: ['u1'],
    })
    const d = await draft(id, '李工12月31日发设备样本')
    assert.equal(d.summary, '示例模型输出')
    assert.equal(writes, 0)
    await host('meetings/' + id + '/publish', d)
    while (await tick('office')) {}
    assert.equal(writes, 1)
    const t = all('task').find((t) => t.mid === id)
    assert.equal(t.sync, 'failed')
    await db.prepare("UPDATE jobs SET due=0 WHERE type='write'").run()
    await tick('office')
    assert.equal(writes, 1)
    assert.equal(get('task', t.id).external_id, 'T-01')
    task.status = 'done'
    await enqueue(id, 'sync', { task: t.id })
    while (await tick('office')) {}
    assert.equal(get('task', t.id).status, 'done')
    assert.ok(notifications >= 4)
  } finally {
    remote.close()
    Object.assign(cfg, { llm: '', modelName: '', taskApi: '', hook: '' })
  }
})
