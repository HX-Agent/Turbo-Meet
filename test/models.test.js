import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:http'
import { dashboardSchema } from '../server/model-contracts.ts'
fs.mkdirSync('.cache', { recursive: true })
Object.assign(process.env, {
  HOST: '127.0.0.1',
  DEMO: 'false',
  BASE_URL: 'http://127.0.0.1:3860',
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/model-test-')),
  TASK_API: '',
  WEBHOOK_URL: '',
  MODEL_PROFILES_FILE: '',
  LLM_URL: '',
  LOCAL_AI: 'false',
})
const { app } = await import('../server/api.js')
const { cfg, media } = await import('../server/config.ts')
const { setProcessing } = await import('../server/domain.js')
const { get, put, db, userToken, now, update, enqueue } = await import('../server/db.js')
const { tick } = await import('../server/jobs.js')
const { wav } = await import('../server/audio.js')
const { loadProfiles, pruneCalls } = await import('../server/models.ts')
let failAudio = 0,
  pauseNextSpeech,
  failText = false
const requests = []
const mock = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  requests.push({ url: req.url, body: raw.toString('utf8') })
  if (req.headers.authorization !== 'Bearer fixture-private') {
    res.statusCode = 401
    return res.end()
  }
  if (req.url === '/speech') {
    if (pauseNextSpeech) {
      const pause = pauseNextSpeech
      pauseNextSpeech = undefined
      pause.started.resolve()
      await pause.release.promise
    }
    if (failAudio && --failAudio === 0) {
      res.statusCode = 503
      return res.end('sensitive error')
    }
    return res.end(JSON.stringify({ text: '模拟转写记录' }))
  }
  const body = JSON.parse(raw)
  const data = JSON.parse(body.messages[1].content)
  const out = data.test ? { ok: true } : { summary: '模拟会议摘要', items: [] }
  if (failText) out.items = [{ kind: 'fact', title: '错误引用', refs: ['bad-ref'] }]
  res.end(
    JSON.stringify({
      usage: { prompt_tokens: 100, completion_tokens: 50 },
      choices: [{ message: { content: JSON.stringify(out) } }],
    }),
  )
})
mock.listen(0, '127.0.0.1')
await once(mock, 'listening')
const remote = 'http://127.0.0.1:' + mock.address().port
const textProfile = {
  kind: 'llm',
  model: 'chat-v1',
  id: 'llm1',
  label: '标准分析',
  url: remote + '/chat',
  key: 'fixture-private',
  inputPerMillion: 2,
  outputPerMillion: 4,
}
const speech = {
  kind: 'asr',
  id: 'speech',
  model: 'speech-v1',
  label: '语音',
  url: remote + '/speech',
  key: 'fixture-private',
  perHour: 3.6,
}
cfg.profiles = [textProfile, speech, { ...textProfile, id: 'llm2', model: 'chat-v2', url: remote + '/other' }]
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
for (const uid of ['root', 'staff'])
  await put('user', { id: uid, admin: uid === 'root', name: uid === 'root' ? '王工' : '周工', aliases: [] })
const admin = 'ameet=' + (await userToken('root')),
  staff = 'ameet=' + (await userToken('staff')),
  agent = 'Bearer ' + (await userToken('root', 'agent'))
const call = async (url, data, expected = 200, auth = admin) => {
  const multi = data instanceof FormData
  const r = await fetch(base + url, {
    method: data ? 'POST' : 'GET',
    headers: {
      ...(auth.startsWith('Bearer') ? { authorization: auth } : { cookie: auth }),
      ...(multi ? {} : { 'content-type': 'application/json' }),
    },
    body: multi ? data : JSON.stringify(data),
  })
  const out = await r.json()
  assert.equal(r.status, expected, url + ' ' + JSON.stringify(out).slice(0, 90))
  return out
}
after(() => {
  server.close()
  mock.close()
  db.close()
})
const dashboard = await call('models')
const [llm, asr, next] = dashboard.profiles
const selection = { revision: 0, minutes: 10, llm: llm.ref, asr: asr.ref }
const create = async (params = {}) =>
  (await call('meetings', { title: '模型验收', participants: ['staff'], ...params })).id
const key = (mid) => 'meetings/' + mid
test('模型 · 清单与管理员权限，测试连接仅发送固定内容，无隐式音频授权', async () => {
  assert.equal(loadProfiles('docs/model-profiles.example.json').length, 2)
  const file = path.join(cfg.dir, 'invalid.json')
  fs.writeFileSync(file, JSON.stringify([speech]))
  assert.throws(() => loadProfiles(file), /HTTPS/)
  assert.equal(dashboard.policy.asr, '')
  assert.doesNotMatch(JSON.stringify(dashboard), /fixture-private|127\.0\.0\.1/)
  await call('models', undefined, 403, staff)
  await call('models/probe', { kind: 'asr', ref: asr.ref }, 403, agent)
  await call('models', { ...selection, minutes: 0 }, 400)
  await call('models', { ...selection, url: remote }, 400)
  await call('models', selection)
  await call('models', selection, 409)
  await call('meetings', { title: 'Agent', record: true, audioModel: asr.ref }, 403, agent)
  assert.equal(requests.length, 0)
  const local = get('meeting', await create({ record: true }))
  assert.equal(local.modelPlan.audio, null)
  assert.equal(local.modelPlan.text, null)
  for (const { kind, ref } of [asr, llm]) await call('models/probe', { kind, ref })
  assert.equal(requests.length, 2)
  assert.match(requests[0].body, /segment.wav/)
  assert.doesNotMatch(requests[1].body, /模型验收/)
  const { stats } = await call('models')
  assert.equal(stats.find((s) => s.kind === 'asr').audio, 1000)
  assert.equal(stats.find((s) => s.kind === 'asr').cost, 1000)
  assert.equal(stats.find((s) => s.kind === 'llm').cost, 400)
})
test('模型 · 逐会锁定文字服务、姓名遮盖、拒绝过期配置和未授权云端重试', async () => {
  const mid = await create({ useAI: true, textModel: llm.ref, liveAI: true })
  assert.equal(get('meeting', mid).modelPlan.minutes, 10)
  await call('models', { ...selection, revision: 1, llm: next.ref, minutes: 3 })
  await call('meetings', { title: '旧配置', useAI: true, textModel: llm.ref }, 409)
  await call(key(mid) + '/import', { text: '王工明天提交一号台架报告。', consent: true })
  await tick('media')
  assert.equal(get('meeting', mid).status, 'review')
  assert.equal(requests.at(-1).url, '/chat')
  assert.doesNotMatch(requests.at(-1).body, /王工|模型验收/)
  const local = await create()
  await call(key(local) + '/import', { text: '无外发', consent: true })
  await tick('media')
  await call(key(local) + '/retry', { rev: get('meeting', local).rev, useAI: true }, 403)
  const disabled = await create({ useAI: true, textModel: next.ref })
  await call(key(disabled) + '/import', { text: '原连接已撤除', consent: true })
  const last = cfg.profiles.pop(),
    count = requests.length
  await tick('media')
  assert.equal(get('meeting', disabled).status, 'failed')
  assert.equal(requests.length, count)
  cfg.profiles.push(last)
})
test('模型 · 音频外发需要额外授权，分段失败从断点继续，文字分析失败不重发录音', async () => {
  const mid = await create({ record: true, audioModel: asr.ref, textModel: next.ref, useAI: true })
  const api = key(mid),
    before = requests.length
  await call(api + '/join', { consent: true }, 403, staff)
  const guestMid = await create({ record: true, audioModel: asr.ref })
  const { link } = await call(key(guestMid) + '/guest', {})
  const guestMeeting = get('meeting', guestMid)
  guestMeeting.status = 'live'
  await update(guestMeeting)
  const code = link.split('/').pop()
  await call('guest/' + guestMid, { code, consent: true, name: '访客' }, 403, '')
  const form = new FormData()
  const bytes = Buffer.alloc(26 * 32000)
  form.set('audio', new Blob([wav(bytes.length), bytes]), 'input.wav')
  form.set('consent', 'true')
  await call(api + '/import', form, 403)
  assert.equal(requests.length, before)
  form.set('audioConsent', asr.ref)
  await call(api + '/import', form)
  failAudio = 2
  await tick('media')
  let m = get('meeting', mid)
  assert.equal(m.status, 'failed')
  assert.equal(m.media[0].transcribedTo, 25)
  assert.equal(m.rows.length, 1)
  const first = m.rows[0].id
  assert.doesNotMatch(m.error, /sensitive/)
  await call(api + '/retry', { rev: m.rev, useAI: true }, 403)
  await call(api + '/retry', { rev: m.rev, useAI: true, audioConsent: asr.ref })
  failText = true
  await tick('media')
  m = get('meeting', mid)
  assert.equal(m.status, 'failed')
  assert.equal(m.rows.length, 2)
  assert.equal(m.rows[0].id, first)
  failText = false
  await call(api + '/retry', { rev: m.rev, useAI: true })
  await tick('media')
  m = get('meeting', mid)
  assert.equal(m.status, 'review')
  assert.equal(m.rows.length, 2)
  assert.equal(m.rows[1].at, 25)
  assert.deepEqual(
    requests.slice(before).map((r) => r.url),
    ['/speech', '/speech', '/speech', '/other', '/other'],
  )
  for (const r of requests.filter((r) => r.url === '/speech'))
    assert.doesNotMatch(r.body, /王工|模型验收|input\.wav/)
  const dashboard = await call('models')
  assert.doesNotMatch(JSON.stringify(dashboard), /fixture-private|模拟转写记录|sensitive error|王工/)
  assert.equal(dashboard.stats.find((s) => s.model.includes('chat-v2')).failures, 1)
  assert.equal(dashboard.stats.find((s) => s.kind === 'asr').failures, 1)
})
test('模型 · 云端字幕按独立音轨归属，重复片段跳过，会末只补录音尾段', async () => {
  const mid = await create({ record: true, audioModel: asr.ref })
  const m = get('meeting', mid),
    before = requests.length
  m.status = 'live'
  m.started = now()
  const track = { id: 'trialtrack', offset: 4, speaker: '王工' }
  const bytes = Buffer.alloc(64000)
  fs.writeFileSync(path.join(media, track.id + '.wav'), Buffer.concat([wav(bytes.length), bytes]))
  m.media = [track]
  await update(m)
  for (let i = 0; i < 2; i++) {
    await enqueue(mid, 'caption', { track, to: 1 })
    await tick('caption')
  }
  const latest = get('meeting', mid)
  assert.equal(latest.rows.length, 1)
  assert.equal(latest.rows[0].speaker, '王工')
  assert.equal(latest.rows[0].at, 4)
  await setProcessing(latest)
  await tick('analysis')
  const final = get('meeting', mid)
  assert.equal(final.status, 'review')
  assert.equal(final.rows[0].id, latest.rows[0].id)
  assert.equal(final.rows[1].at, 5)
  assert.equal(requests.length - before, 2)
  assert.doesNotMatch(requests.at(-1).body, /王工|trialtrack/)
})
test('模型 · PostgreSQL 数字字符串与 SQLite 数值使用同一格式，拒绝错误时间、溢出计数和密钥', async () => {
  const stat = {
    kind: 'asr',
    model: 'demo',
    calls: '2',
    failures: '0',
    average: '21.5000',
    inputs: null,
    outputs: null,
    metered: '0',
    audio: '2000',
    cost: null,
    priced: '0',
  }
  const row = { model: 'demo', operation: '转写', outcome: 'ok', elapsed_ms: '22', at_ms: String(now()) }
  const input = { ...dashboard, stats: [stat], recent: [row] }
  const normalized = dashboardSchema.parse(input)
  assert.equal(normalized.stats[0].calls, 2)
  assert.equal(normalized.stats[0].average, 21.5)
  assert.equal(normalized.stats[0].cost, null)
  assert.equal(normalized.recent[0].at_ms, Number(row.at_ms))
  assert.deepEqual(dashboardSchema.parse(normalized), normalized)
  for (const at_ms of [undefined, '', null, false, 'NaN', -1, 8640000000000001])
    assert.equal(dashboardSchema.safeParse({ ...input, recent: [{ ...row, at_ms }] }).success, false)
  assert.equal(
    dashboardSchema.safeParse({ ...input, stats: [{ ...stat, calls: '9007199254740992' }] }).success,
    false,
  )
  assert.equal(dashboardSchema.safeParse({ ...input, profiles: [{ ...asr, key: 'private' }] }).success, false)
})
async function liveTrack(id) {
  const mid = await create({ record: true, audioModel: asr.ref })
  const m = get('meeting', mid)
  const track = { id, offset: 0, speaker: id }
  const bytes = Buffer.alloc(64000)
  fs.writeFileSync(path.join(media, id + '.wav'), Buffer.concat([wav(bytes.length), bytes]))
  Object.assign(m, { status: 'live', started: now(), media: [track] })
  await update(m)
  await enqueue(mid, 'caption', { track, to: 1 })
  await enqueue(mid, 'caption', { track, to: 2 })
  return mid
}
test('模型 · 慢请求不阻塞另一场，同场字幕和收尾互斥且不重传', { timeout: 10000 }, async () => {
  const before = requests.length
  const slow = await liveTrack('slowtrack')
  const fast = await liveTrack('fasttrack')
  const gate = { started: Promise.withResolvers(), release: Promise.withResolvers() }
  pauseNextSpeech = gate
  const first = tick('caption')
  try {
    await gate.started.promise
    assert.equal(await tick('caption'), true)
    assert.equal(get('meeting', fast).media[0].transcribedTo, 1)
    assert.equal(get('meeting', slow).rows.length, 0)
    await tick('caption')
    assert.equal(get('meeting', fast).media[0].transcribedTo, 2)
    assert.equal(await tick('caption'), false)
    await setProcessing(get('meeting', slow))
    assert.equal(await tick('analysis'), false)
    assert.equal(await tick('media'), false)
  } finally {
    gate.release.resolve()
    await first
  }
  assert.equal(get('meeting', slow).media[0].transcribedTo, 1)
  await tick('analysis')
  await tick('caption')
  const final = get('meeting', slow)
  assert.equal(final.status, 'review')
  assert.deepEqual(
    final.rows.map((r) => [r.speaker, r.at]),
    [
      ['slowtrack', 0],
      ['slowtrack', 1],
    ],
  )
  assert.equal(requests.length - before, 4)
})
test('模型 · 转写失败时同场排队字幕暂停，其他会议继续', async () => {
  const paused = await liveTrack('pausedtrack')
  const fast = await liveTrack('nexttrack')
  const before = requests.length
  failAudio = 1
  await tick('caption')
  await tick('caption')
  await tick('caption')
  await tick('caption')
  assert.equal(get('meeting', paused).audioPaused, true)
  assert.equal(get('meeting', paused).rows.length, 0)
  assert.equal(get('meeting', fast).rows.length, 2)
  assert.equal(requests.length - before, 3)
})
test('模型 · 会中关闭云端音频后不能继续外发，30 天调用记录清理', async () => {
  const mid = await create({ record: true, audioModel: asr.ref })
  const m = get('meeting', mid)
  m.status = 'live'
  m.started = now()
  await update(m)
  await call(key(mid) + '/agent/stop-audio', {}, 404, staff)
  await call(key(mid) + '/agent/stop-audio', {})
  assert.equal(get('meeting', mid).modelPlan.audio, null)
  const current = get('meeting', mid)
  const track = { id: 'stopped', offset: 0, speaker: '王工' }
  fs.writeFileSync(path.join(media, track.id + '.wav'), Buffer.concat([wav(32000), Buffer.alloc(32000)]))
  current.media = [track]
  await update(current)
  const before = requests.length
  await enqueue(mid, 'caption', { track, to: 1 })
  await tick('caption')
  assert.equal(requests.length, before)
  await db.prepare('UPDATE model_calls SET at_ms=?').run(now() - 31 * 86400000)
  await pruneCalls()
  assert.equal((await call('models')).recent.length, 0)
})
