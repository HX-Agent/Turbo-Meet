import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
fs.mkdirSync('.cache', { recursive: true })
Object.assign(process.env, {
  HOST: '127.0.0.1',
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/agent-')),
  DEMO: 'true',
  BASE_URL: 'http://127.0.0.1:3860',
  WEBHOOK_URL: '',
  TASK_API: '',
  LLM_URL: '',
  LLM_KEY: '',
  LOCAL_AI: 'false',
})
const { app } = await import('../server/api.js')
const { cfg } = await import('../server/config.ts')
const { seed, create, setProcessing } = await import('../server/domain.js')
const { db, get, all, update, now, userToken } = await import('../server/db.js')
const { captionBoundary } = await import('../server/live.js')
const { observe, preview, stopAgent, recoverAgents } = await import('../server/agent.ts')
const { aliases, summarize } = await import('../server/agent-model.ts')
const { tick } = await import('../server/jobs.js')
const { modelOptions } = await import('../server/models.ts')
await seed()
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port + '/api/meetings/'
const auth = { cookie: 'ameet=' + (await userToken('u0')) }
const member = { cookie: 'ameet=' + (await userToken('u1')) }
const token = { authorization: 'Bearer ' + (await userToken('u0', 'agent')) }
const log = []
let bad = false,
  finishReason,
  suspend,
  entered
const mock = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const payload = JSON.parse(JSON.parse(body).messages[1].content)
  log.push(payload)
  if (suspend) {
    entered()
    await suspend
  }
  const refs = bad ? ['not-a-row'] : payload.records.map((r) => r.id)
  const reply = payload.question
    ? { answer: '依据原文回答', refs }
    : {
        summary: '候选摘要',
        items: [...(payload.draft?.items || []), { kind: 'fact', title: '原文陈述', refs }],
      }
  res.end(
    JSON.stringify({
      choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(reply) } }],
    }),
  )
})
mock.listen(0, '127.0.0.1')
await once(mock, 'listening')
cfg.llm = 'http://127.0.0.1:' + mock.address().port
cfg.modelName = 'fixture'
after(() => {
  for (const m of all('meeting')) stopAgent(m.id)
  mock.close()
  server.close()
  db.close()
})
async function request(mid, route, body, headers = auth, status = 200) {
  const r = await fetch(url + mid + route, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json()
  assert.equal(r.status, status, JSON.stringify(data))
  return data
}
test('笔记网络重试仅追加一次，编号冲突或其他成员提交均拒绝', async () => {
  const mid = await start()
  const body = { text: '本次回归记录', requestId: crypto.randomUUID() }
  await request(mid, '/note', body)
  await request(mid, '/note', body)
  await request(mid, '/note', { ...body, text: '其他文字' }, auth, 409)
  await request(mid, '/note', body, member, 404)
  assert.equal(get('meeting', mid).rows.filter((r) => r.id === body.requestId).length, 1)
  stopAgent(mid)
})
async function start(cloud = false) {
  const m = await create(
    {
      title: '验证',
      participants: ['u1'],
      agenda: '私有议程',
      useAI: cloud,
      liveAI: cloud,
      textModel: cloud ? (await modelOptions()).llm.ref : undefined,
    },
    'u0',
  )
  m.status = 'live'
  m.started = now()
  await update(m)
  observe(m)
  return m.id
}
const note = (id, text) => request(id, '/note', { text })
const ask = (id, question, cloud = false, expected = 200) =>
  request(id, '/agent/ask', { question, cloud }, auth, expected)
const refresh = (id) => request(id, '/agent/preview', {})
const { successionTimer, succeed, changeRole, permissions } = await import('../server/roles.js')
const { onlineIds } = await import('../server/live.js')
test('参会人可邀请内部同事，旧授权不再生效，只有当前主持人可控场', async () => {
  const mid = await start()
  const m = get('meeting', mid)
  m.cohosts = ['u1']
  m.reviewer = 'u1'
  await update(m, false)
  await request(mid, '/invite', { participants: ['u2'] }, member)
  assert.ok(get('meeting', mid).participants.includes('u2'))
  await request(mid, '/guest', {}, member, 404)
  const role = (op, uid, roleRev, headers, status) =>
    request(mid, '/roles', { op, uid, roleRev }, headers, status)
  for (const op of ['addCo', 'removeCo', 'reviewer', 'first']) await role(op, 'u1', 0, auth, 400)
  await role('transfer', 'u1', 0, token, 403)
  await role('transfer', 'u0', 0, member, 403)
  await role('transfer', 'guest-123', 0, auth, 400)
  await request(mid, '/note', { text: '没有权限' }, member, 404)
  await request(mid, '/agent/preview', {}, member, 404)
  await request(mid, '/moderate', { op: 'mute', uid: 'u0' }, member, 404)
  await request(mid, '/end', {}, member, 404)
  const transfer = (roleRev, online) =>
    changeRole(mid, 'u0', { op: 'transfer', uid: 'u1', roleRev }, new Set(online))
  await assert.rejects(transfer(1, ['u1']), { status: 409 })
  await assert.rejects(transfer(0, []), { status: 409 })
  await transfer(0, ['u1'])
  await request(mid, '/note', { text: '交接后笔记' }, member)
  const detail = await request(mid, '', undefined, member)
  assert.equal(detail.permissions.manage, true)
  assert.equal(detail.rows[0].author, 'u1')
  assert.equal(detail.cohosts, undefined)
  assert.equal(detail.context, undefined)
  assert.equal(detail.audit, undefined)
  await request(mid, '/note', { text: '已离任' }, auth, 404)
  stopAgent(mid)
})
test('接管按在线入会时间，过滤访客、录音、被移出和未入会者。中断、重连清除计时', async () => {
  const mid = await start()
  await request(mid, '/invite', { participants: ['u2', 'u3'] })
  const m = get('meeting', mid)
  m.blocked.push('u3')
  await update(m, false)
  const p = (identity, ms, state = 2) => ({ identity, state, joinedAtMs: BigInt(ms), joinedAt: 1n })
  const online = onlineIds([
    p('u1', 1200),
    p('guest-a', 1),
    p('u2', 1100),
    p('rec-a', 2),
    p('u0', 100, 3),
    p('u3', 1000),
    p('u4', 900),
  ])
  assert.deepEqual([...online], ['u4', 'u3', 'u2', 'u1'])
  assert.deepEqual([...onlineIds([p('u2', 0), p('u1', 0)])], ['u1', 'u2'])
  const timer = successionTimer()
  for (let t = 0; t < 60000; t += 5000) assert.equal(timer.observe(m, online, t), false)
  assert.equal(timer.observe(m, new Set(['u0', 'u2']), 60000), false)
  assert.equal(timer.observe(m, online, 65000), false)
  for (let t = 120000; t < 180000; t += 5000) assert.equal(timer.observe(m, online, t), false)
  assert.equal(timer.observe(m, online, 180000), true)
  assert.equal(await succeed(m, new Set(['u0', 'u1'])), false)
  assert.equal(await succeed(m, new Set(['u3', 'u4'])), false)
  assert.equal(await succeed(m, online), true)
  assert.equal(await succeed(m, online), false)
  const next = get('meeting', mid)
  assert.equal(next.chair, 'u2')
  assert.equal(next.host, 'u0')
  assert.equal(permissions(next, 'u0').manage, false)
  assert.equal(permissions(next, 'u3').invite, false)
  stopAgent(mid)
})
test('只有创建者和最终主持人可审核，发布与任务记录实际操作者', async () => {
  const mid = await start()
  await request(mid, '/invite', { participants: ['u2'] })
  const former = { cookie: 'ameet=' + (await userToken('u2')) }
  await note(mid, '李工明天提交项目验收清单。')
  await changeRole(mid, 'u0', { op: 'transfer', uid: 'u2', roleRev: 0 }, new Set(['u2']))
  await changeRole(mid, 'u2', { op: 'transfer', uid: 'u1', roleRev: 1 }, new Set(['u1']))
  await setProcessing(get('meeting', mid))
  stopAgent(mid)
  await tick('media')
  const d = get('meeting', mid)
  assert.equal(d.status, 'review')
  for (const uid of ['u0', 'u1'])
    assert.ok(all('notice').some((n) => n.uid === uid && n.mid === mid && n.title.includes('待你审核')))
  assert.equal((await request(mid, '', undefined, former)).rows.length, 0)
  await request(mid, '/publish', d, former, 404)
  assert.equal((await request(mid, '')).permissions.review, true)
  const allowed = await request(mid, '', undefined, member)
  assert.equal(allowed.permissions.review, true)
  assert.equal(allowed.rows.length, 1)
  assert.equal(allowed.versions, undefined)
  const saved = await request(mid, '/draft', d, member)
  await request(mid, '/publish', d, auth, 409)
  await request(mid, '/publish', { ...d, rev: saved.rev }, member)
  const t = all('task').find((t) => t.mid === mid)
  assert.equal(t.host, 'u0')
  assert.equal(t.history[0].by, 'u1')
  assert.ok(all('audit').some((a) => a.mid === mid && a.by === 'u1' && a.action === '确认发布'))
})
test('人员代号保留原文优先级和产品型号，别名按字面匹配', () => {
  const scope = aliases().scope([{ id: 'u1', name: '李明远', aliases: ['李工(研发)', '李工'] }])
  const masked = scope.mask('李工(研发)负责 P1，核对 AP12 和 P1 型号')
  assert.doesNotMatch(masked, /李工|研发/)
  assert.equal(scope.unmask(masked), '李明远负责 P1，核对 AP12 和 P1 型号')
})
test('按发言停顿约 800ms 出段，连续发言不超过 15 秒', () => {
  const check = captionBoundary()
  const voice = new Int16Array(320).fill(300)
  const silence = new Int16Array(320)
  for (let i = 0; i < 40; i++) assert.equal(check(silence), false)
  for (let i = 0; i < 80; i++) assert.equal(check(voice), false)
  for (let i = 0; i < 39; i++) assert.equal(check(silence), false)
  assert.equal(check(silence), true)
  for (let i = 0; i < 749; i++) assert.equal(check(voice), false)
  assert.equal(check(voice), true)
})
test('助手机密性、引用、手工确认、事实与同一审批不重复派单', async () => {
  const id = await start()
  await note(id, '预算为45万元。决定启动试点。李工明天提交清单。')
  const ref = get('meeting', id).rows[0].id
  const outsider = { cookie: 'ameet=' + (await userToken('u3')) }
  for (const [h, s] of [
    [outsider, 404],
    [token, 403],
    [{}, 401],
  ]) {
    await request(id, '/agent/ask', { question: '谁负责' }, h, s)
    await request(id, '/agent/preview', {}, h, s)
  }
  await request(id, '/agent/preview', {}, member, 404)
  const memberAsk = await request(id, '/agent/ask', { question: '预算是多少' }, member)
  assert.deepEqual(memberAsk.refs, [ref])
  await ask(id, '预算', true, 403)
  const result = await ask(id, '预算是多少')
  assert.deepEqual(result.refs, [ref])
  assert.equal((await ask(id, '行动项')).text.includes('李明远'), true)
  assert.equal(log.length, 0)
  const p = await refresh(id)
  assert.ok(p.analysis.items.some((i) => i.kind === 'fact'))
  const memberLive = await request(id, '', undefined, member)
  assert.equal(memberLive.rows.length, 1)
  assert.ok(memberLive.preview?.analysis?.items?.some((i) => i.kind === 'fact'))
  assert.equal((await request(id, '/preview', undefined, member)).through, 1)
  assert.equal((await request(id, '', undefined, token)).preview, undefined)
  assert.equal(JSON.stringify(all('audit')).includes('预算是多少'), false)
  assert.equal(get('meeting', id).preview, undefined)
  assert.equal(get('meeting', id).items.length, 0)
  await setProcessing(get('meeting', id))
  await tick('media')
  const m = get('meeting', id)
  assert.equal(m.status, 'review')
  assert.equal(preview(m), null)
  assert.equal(all('task').filter((t) => t.mid === id).length, 0)
  await request(id, '/publish', m)
  await request(id, '/publish', m, auth, 409)
  assert.equal(all('task').filter((t) => t.mid === id).length, 1)
})
test('跨会跟踪使用本地已发布记录，即使勾选云端也不发送历史资料', async () => {
  const mid = await start(true)
  await note(mid, '试验台资料只在本机查询')
  const count = log.length
  for (const question of ['项目遗留问题', '上次会议决定了什么', '决策变化']) {
    const response = await request(mid, '/agent/ask', { question, cloud: true })
    assert.equal(response.tool, '跨会跟踪')
    assert.deepEqual(response.refs, [])
    assert.doesNotMatch(JSON.stringify(response), /只在本机查询/)
  }
  assert.equal(log.length, count)
  await request(mid, '/agent/stop', {})
})
test('联合预览只传增量、拒绝伪证据、跨会隔离、进程恢复、关闭外发', async () => {
  const id = await start(true),
    other = await start()
  await note(other, '另一个会议的材料')
  await note(id, '李工报告预算为45万元，联系电话13812345678。')
  const a = await refresh(id)
  assert.equal(a.through, 1)
  assert.doesNotMatch(JSON.stringify(log), /李工|私有议程|13812345678|另一个会议/)
  assert.equal((await refresh(id)).revision, 1)
  assert.equal(log.length, 1)
  assert.doesNotMatch(JSON.stringify(get('meeting', id)), /候选摘要/)
  await note(id, '预算调整为46万元。')
  bad = true
  assert.equal((await refresh(id)).through, 1)
  await ask(id, '预算', true, 503)
  bad = false
  const b = await refresh(id)
  assert.equal(b.through, 2)
  assert.equal(log.at(-1).records.length, 1)
  assert.equal(log.at(-1).draft.summary, '候选摘要')
  assert.equal((await ask(id, '预算', true)).refs.length, 2)
  stopAgent(id)
  await recoverAgents()
  for (let j = 0; j < 100 && !preview(get('meeting', id))?.updated; j++)
    await new Promise((r) => setTimeout(r, 10))
  assert.equal(preview(get('meeting', id)).through, 2)
  assert.equal(log.at(-1).records.length, 2)
  await request(id, '/agent/stop', {})
  await ask(id, '预算', true, 403)
  assert.equal(get('meeting', id).liveAI, false)
  assert.equal(get('meeting', id).useAI, false)
  assert.equal(preview(get('meeting', id)), null)
})
test('模型返回合法 JSON 但提示截断或过滤时保留上轮预览，重试仍带未处理的发言', async () => {
  const id = await start(true)
  try {
    await note(id, '第一次记录')
    const previous = await refresh(id)
    await note(id, '第二次记录')
    for (finishReason of ['length', 'content_filter', null]) {
      const failed = await refresh(id)
      assert.match(failed.error, /保留上轮结果/)
      assert.deepEqual(failed.analysis, previous.analysis)
      assert.equal(failed.through, 1)
      assert.equal(failed.pending, 1)
    }
    finishReason = 'stop'
    const next = await refresh(id)
    assert.equal(next.through, 2)
    assert.equal(next.revision, previous.revision + 1)
    assert.equal(log.at(-1).records.length, 1)
  } finally {
    finishReason = undefined
    stopAgent(id)
  }
})
test('模型在途期间新增发言不丢失，结束后迟到的预览被丢弃', async () => {
  const id = await start(true)
  await note(id, '第一句')
  let release
  suspend = new Promise((r) => (release = r))
  const wait = new Promise((r) => (entered = r))
  const active = refresh(id)
  await wait
  await note(id, '第二句')
  assert.equal((await refresh(id)).running, true)
  release()
  suspend = null
  assert.equal((await active).pending, 1)
  suspend = new Promise((r) => (release = r))
  const waiting = new Promise((r) => (entered = r))
  const pending = request(id, '/agent/preview', {}, auth, 409)
  await waiting
  await request(id, '/agent/stop', {})
  release()
  suspend = null
  await pending
  assert.equal(preview(get('meeting', id)), null)
})
test('长会议云端协议分批增量、代号和引用可还原，本地超限明确标注降级', async () => {
  const rows = Array.from({ length: 36 }, (_, n) => ({
    id: 'clip-' + n,
    text: '李明远的项目内容'.repeat(140),
    speaker: '李明远',
    source: 'text',
  }))
  const users = [{ id: 'private-uid', name: '李明远', aliases: [] }]
  const start = log.length
  const { items } = await summarize({
    date: '2026-12-23',
    rows,
    users,
    meeting: { useAI: true, modelPlan: { text: (await modelOptions()).llm } },
  })
  const batches = log.slice(start)
  assert.ok(batches.length >= 3)
  assert.equal(batches[0].draft, null)
  assert.ok(batches.at(-1).draft.items.length)
  assert.deepEqual(
    items.flatMap((x) => x.refs),
    rows.map((r) => r.id),
  )
  assert.doesNotMatch(JSON.stringify(batches), /李明远|private-uid|clip-/)
  const { offline } = await import('../server/inference.js')
  const fallback = await offline({ start: Date.now() }, users, [], rows)
  assert.match(fallback.engine, /超出小模型处理范围/)
})
test('会中已识别的音轨在收尾和重新生成时保留同一证据 ID', async () => {
  const id = await start()
  const m = get('meeting', id)
  const track = { id: 'complete', offset: 0, speaker: '主持人', transcribedTo: 1 }
  const file = path.join(cfg.dir, 'media', 'complete.wav')
  fs.writeFileSync(file, Buffer.alloc(32044))
  m.media = [track]
  m.rows = [
    { id: 'stable', track: 'complete', source: 'audio', text: '决定启动试点', speaker: '主持人', at: 0 },
  ]
  await setProcessing(m)
  await tick('media')
  const draft = get('meeting', id)
  assert.deepEqual(draft.items[0].refs, ['stable'])
  await request(id, '/retry', { rev: draft.rev, useAI: false })
  await tick('media')
  assert.deepEqual(get('meeting', id).items[0].refs, ['stable'])
})
