import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'

fs.mkdirSync('.cache', { recursive: true })
const dataDir = fs.mkdtempSync(path.resolve('.cache/speaker-review-'))
Object.assign(process.env, {
  DATA_DIR: dataDir,
  DEMO: 'true',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
})
const { app } = await import('../server/api.js')
const { media } = await import('../server/config.ts')
const { wav } = await import('../server/audio.ts')
const { db, get, put, all, userToken } = await import('../server/db.js')
const { seed, listFor, detail } = await import('../server/domain.js')
const { tick, sweep } = await import('../server/jobs.js')
const { day, rules, normalize } = await import('../server/extract.ts')
const {
  initSpeakerReview,
  applySpeakerReview,
  currentSpeakerReview,
  presentSpeakerView,
  speakerEvidence,
  speakerReviewSchema,
  summarizeSpeakerAttendance,
} = await import('../server/speaker-review.ts')

await seed()
const directory = [
  { id: 'a', name: '甲' },
  { id: 'b', name: '乙' },
  { id: 'c', name: '丙' },
  { id: 'same-1', name: '同名' },
  { id: 'same-2', name: '同名' },
  { id: 'disabled', name: '停用者', disabled: true },
].map((user) => ({ department: '测试', aliases: [], ...user }))
for (const u of directory) await put('user', u)

const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
after(async () => {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  const target = fs.realpathSync(dataDir)
  const cache = fs.realpathSync('.cache')
  assert.equal(path.dirname(target), cache)
  fs.rmSync(target, { recursive: true })
})

async function request(url, { body, auth = 'u0', expected = 200 } = {}) {
  const headers = auth ? { cookie: credentials[auth] } : {}
  const response = await fetch(base + url, {
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    method: body === undefined ? 'GET' : 'POST',
    body: JSON.stringify(body),
  })
  const json = response.headers.get('content-type')?.includes('json')
  const result = json ? await response.json() : Buffer.from(await response.arrayBuffer())
  assert.equal(response.status, expected, url + ' ' + (result.error || ''))
  return result
}

const credentials = {}
for (const uid of ['u0', 'u1', 'u2', 'u4', 'u5', 'guest-test']) {
  if (uid.startsWith('guest-')) await put('user', { id: uid, name: '访客', aliases: [] })
  credentials[uid] = 'ameet=' + (await userToken(uid))
}

async function meeting(project, text, { shared = true } = {}) {
  const { id } = await request('meetings', {
    body: { title: '共麦核对', project_id: project, participants: ['u1', 'u2', 'u4', 'guest-test'] },
  })
  const url = 'meetings/' + id
  await request(url + '/import', { body: { text, consent: true } })
  const m = await get('meeting', id)
  m.chair = 'u1'
  m.blocked = ['u4']
  if (shared) {
    const track = { id: 'mic-' + id, speaker: '甲', uid: 'a', offset: 0, transcribedTo: 0 }
    m.media = [track]
    fs.writeFileSync(path.join(media, track.id + '.wav'), wav(0))
    m.rows = m.rows.map((r) => ({ ...r, track: track.id, source: 'audio' }))
  }
  await put('meeting', m)
  assert.equal(await tick('analysis'), true)
  return { id, url, raw: m.rows, track: m.media[0]?.id, draft: await request(url) }
}

const threeRoles = '说话人A：讨论进度。\n说话人B：已记录。\n说话人C：补充说明。'

test('F-403 #26 · 初始化仅依据本场、纯文本无共麦推断，审阅可补齐新增片段', async () => {
  const single = {
    rev: 2,
    rows: [{ id: 'one', text: '我会提交报告', speaker: 'Speaker 1' }],
    media: [{ id: 'mic', uid: 'a' }],
  }
  const initial = initSpeakerReview(single)
  assert.deepEqual(initial.sharedTrackIds, [])
  assert.equal(initial.segments.one.status, 'unverified')
  assert.equal(initial.segments.one.mappedUid, null)
  assert.deepEqual(summarizeSpeakerAttendance(single).verifiedUids, [])
  const imported = { ...single, rows: [...single.rows, { id: 'two', text: '同意', speaker: 'Speaker 2' }] }
  assert.deepEqual(initSpeakerReview(imported).sharedTrackIds, ['mic'])
  const textOnly = await meeting('plain-text', '甲：我会提交报告。', { shared: false })
  assert.deepEqual(textOnly.draft.speakerReview.sharedTrackIds, [])
  assert.equal(textOnly.draft.items[0].owner, '')
  assert.deepEqual(textOnly.draft.rows, textOnly.raw)
  await applySpeakerReview(single, { rev: 2, roles: [{ roleId: 'role-A', mappedUid: 'a' }] }, 'u0', directory)
  assert.equal(
    currentSpeakerReview({ ...imported, speakerReview: single.speakerReview }).segments.two.status,
    'unverified',
  )
})

test('F-403 #26/#27 · 角色、显式未知、低置信度、并发版本、批量历史及跨会议隔离', async () => {
  const { id, url, raw, track, draft } = await meeting('roles', threeRoles)
  const [a, b, c] = raw.map((r) => r.id)
  assert.deepEqual(draft.speakerReview.sharedTrackIds, [track])
  assert.deepEqual(
    draft.speakerReview.roles.map((r) => r.roleId),
    ['role-A', 'role-B', 'role-C'],
  )
  const patch = {
    rev: draft.rev,
    roles: [
      { roleId: 'role-A', mappedUid: 'a', candidateUids: ['a', 'b'], note: '内部草稿' },
      { roleId: 'role-B', mappedUid: 'b' },
      { roleId: 'role-C', mappedUid: null, status: 'unknown', confidence: 'low' },
    ],
    segments: { [b]: { status: 'conflict' }, [c]: { status: 'unknown', confidence: 'low' } },
  }
  const preview = await request(url + '/speaker-review/preview', { auth: 'u1', body: patch })
  assert.deepEqual(preview.affectedSegmentIds, [a, b, c])
  assert.deepEqual(preview.attendance.addedUids, ['a'])
  assert.equal((await get('meeting', id)).speakerReview, undefined)
  const saved = await request(url + '/speaker-review', { auth: 'u1', body: patch })
  assert.ok(speakerReviewSchema.safeParse(saved.review).success)
  assert.equal(saved.review.segments[a].verifiedBy, 'u1')
  assert.ok(saved.review.segments[a].verifiedAt >= draft.updated)
  assert.equal(saved.review.segments[b].status, 'conflict')
  assert.equal(saved.review.segments[c].confidence, 'low')
  assert.equal(saved.review.segments[c].status, 'unknown')
  assert.equal(saved.review.segments[c].segmentId, c)
  assert.deepEqual(saved.speakerAttendance.verifiedUids, ['a'])
  await request(url + '/speaker-review', { body: patch, expected: 409 })
  await request(url + '/speaker-review/preview', { body: patch, expected: 409 })

  const changed = await request(url + '/speaker-review', {
    body: {
      rev: saved.rev,
      roles: [
        { roleId: 'role-B', mappedUid: 'c' },
        { roleId: 'role-C', mappedUid: 'a' },
      ],
    },
  })
  assert.equal(changed.review.segments[b].status, 'conflict')
  assert.equal(changed.review.segments[c].status, 'unknown')
  const resolved = await request(url + '/speaker-review', {
    body: { rev: changed.rev, segments: { [b]: { roleId: 'role-B' } } },
  })
  assert.equal(resolved.review.segments[b].status, 'verified')
  assert.equal(resolved.review.segments[b].mappedUid, 'c')
  assert.deepEqual(resolved.review.history.at(-1).before, changed.review.segments[b])
  assert.deepEqual(resolved.review.history.at(-1).after, resolved.review.segments[b])

  const batched = await request(url + '/speaker-review', {
    body: {
      rev: resolved.rev,
      batchConfirm: { targetIds: ['role-A', a, b], mappedUid: 'b', confidence: 'low', reason: '回听确认' },
    },
  })
  const history = batched.review.history.at(-1)
  assert.equal(history.scope, 'batch')
  assert.equal(history.reason, '回听确认')
  assert.deepEqual(history.before.roles['role-A'], resolved.review.roles[0])
  assert.deepEqual(history.before.segments[a], resolved.review.segments[a])
  assert.deepEqual(history.before.segments[b], resolved.review.segments[b])
  assert.deepEqual(history.after.segments[a], batched.review.segments[a])
  assert.deepEqual(history.after.segments[b], batched.review.segments[b])
  const stored = await get('meeting', id)
  assert.deepEqual(stored.rows, raw)
  assert.deepEqual(stored.speakerReview, batched.review)

  // Two writers using the same current revision can never both update it.
  const submit = (auth) =>
    fetch(base + url + '/speaker-review', {
      method: 'POST',
      headers: { cookie: credentials[auth], 'content-type': 'application/json' },
      body: JSON.stringify({ rev: batched.rev, segments: { [b]: { status: 'unknown' } } }),
    })
  const results = await Promise.all([submit('u0'), submit('u1')])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  await Promise.all(results.map((r) => r.json()))

  const next = await meeting('roles-next', threeRoles)
  assert.equal(next.draft.speakerReview.roles[0].roleId, 'role-A')
  assert.equal(next.draft.speakerReview.roles[0].mappedUid, null)
  assert.deepEqual(next.draft.speakerReview.roles[0].candidateUids, [])
  assert.deepEqual(next.draft.speakerReview.history, [])
})

test('F-403 #27 · 核对与回听权限及发布后公开视图', async () => {
  const { id, url, raw, track, draft } = await meeting('permissions', threeRoles)
  const patch = {
    rev: draft.rev,
    roles: [{ roleId: 'role-A', mappedUid: 'a', candidateUids: ['b'], note: '未公开候选草稿' }],
  }
  for (const auth of ['u2', 'u4', 'u5', 'guest-test']) {
    await request(url + '/speaker-review', { auth, expected: 404 })
    await request(url + '/speaker-review', { auth, body: patch, expected: 404 })
    await request(url + '/speaker-review/preview', { auth, body: patch, expected: 404 })
    await request(url + '/audio/' + track, { auth, expected: 404 })
  }
  await request(url + '/audio/' + track, { auth: '', expected: 401 })
  const chairAudio = await request(url + '/audio/' + track, { auth: 'u1' })
  assert.equal(chairAudio.toString('ascii', 0, 4), 'RIFF')
  const token = await userToken('u0', 'agent')
  const agent = await fetch(base + url + '/speaker-review', { headers: { authorization: 'Bearer ' + token } })
  assert.equal(agent.status, 403)
  await agent.json()
  const privateDetail = await request(url, { auth: 'u2' })
  assert.deepEqual(privateDetail.rows, [])
  assert.equal(privateDetail.speakerReview, undefined)
  assert.equal(privateDetail.speakerView, undefined)
  const saved = await request(url + '/speaker-review', { auth: 'u1', body: patch })
  await request(url + '/publish', { auth: 'u1', body: { rev: saved.rev, summary: '核对完成', items: [] } })
  const published = await request(url, { auth: 'u2' })
  assert.equal(published.speakerReview, undefined)
  assert.equal(published.speakerAttendance, undefined)
  assert.deepEqual(published.speakerView.roles, [])
  assert.deepEqual(published.speakerView.sharedTrackIds, [])
  assert.equal(published.speakerView.segments[0].resolvedSpeaker, '甲')
  assert.equal(published.speakerView.segments[0].verifiedBy, null)
  assert.equal(published.speakerView.segments[0].verifiedAt, null)
  assert.equal(published.speakerView.segments[0].segmentId, raw[0].id)
  assert.doesNotMatch(JSON.stringify(published), /未公开候选草稿|candidateUids|核对共麦发言人/)
  assert.equal((await detail(await get('meeting', id), 'u2')).speakerReview, undefined)
  assert.ok((await listFor('u0')).find((m) => m.id === id))
  for (const uid of ['u0', 'u2'])
    assert.equal((await listFor(uid)).find((m) => m.id === id).speakerReview, undefined)
  await request(url + '/audio/' + track, { auth: 'u2' })
  for (const auth of ['u4', 'guest-test']) await request(url + '/audio/' + track, { auth, expected: 404 })
  await request(url + '/speaker-review', { body: { ...patch, rev: saved.rev + 1 }, expected: 409 })
  const expired = await get('meeting', id)
  expired.expires = Date.now() - 1
  await put('meeting', expired)
  await sweep()
  assert.equal((await get('meeting', id)).speakerReview, undefined)
})

test('F-403 #28/A44 · 明确指派给乙和丙、负责人独立、更正与暂缓发布', async () => {
  const { id, url, raw, draft } = await meeting(
    'A44',
    '说话人A：安排乙明天写报告，丙明天跟客户。\n说话人B：我会明天跟进报价。\n说话人C：问题：权限还没定。',
  )
  const [a, b] = raw.map((r) => r.id)
  const tasks = draft.items.filter((i) => i.kind === 'task')
  assert.deepEqual(
    tasks.map(({ title, owner }) => [title, owner]),
    [
      ['写报告', 'b'],
      ['跟客户', 'c'],
      ['跟进报价', ''],
    ],
  )
  assert.equal(draft.items.filter(({ kind }) => kind === 'question').length, 1)
  assert.deepEqual(draft.speakerAttendance.verifiedUids, [])
  const missing = await request(url + '/publish', { body: draft, expected: 400 })
  assert.match(missing.error, /未核实的共麦原文.*暂缓/)

  // A legacy generated owner whose name comes from the track cannot pass as a confirmed assignment.
  const legacy = await get('meeting', id)
  legacy.items.find((i) => i.id === tasks[2].id).owner = 'a'
  await put('meeting', legacy)
  const invalid = await request(url + '/publish', { body: await request(url), expected: 400 })
  assert.match(invalid.error, /未核实的共麦原文/)
  const patch = { rev: draft.rev, segments: { [a]: { mappedUid: 'a' }, [b]: { status: 'conflict' } } }
  const preview = await request(url + '/speaker-review/preview', { body: patch })
  assert.deepEqual(
    preview.affectedItems.filter((i) => i.kind === 'task').map((i) => i.id),
    tasks.map((i) => i.id),
  )
  const checked = await request(url + '/speaker-review', { body: patch })
  assert.deepEqual(checked.speakerAttendance.verifiedUids, ['a'])
  let m = await get('meeting', id)
  assert.equal(presentSpeakerView(m, directory).segments[0].attributionSource, 'review')
  assert.deepEqual(m.rows, raw)
  assert.deepEqual(
    m.items.slice(0, 2).map((i) => i.owner),
    ['b', 'c'],
  )
  const rejected = await request(url + '/publish', { body: await request(url), expected: 400 })
  assert.match(rejected.error, /发言归属存在冲突.*暂缓/)
  assert.equal((await get('meeting', id)).status, 'review')

  const corrected = await request(url + '/speaker-review', {
    body: { rev: checked.rev, segments: { [a]: { mappedUid: 'c' } } },
  })
  assert.deepEqual(corrected.speakerAttendance.verifiedUids, ['c'])
  assert.equal(corrected.speakerView.segments[0].resolvedSpeaker, '丙')
  const ready = await request(url)
  ready.items.find((i) => i.id === tasks[2].id).state = 'hold'
  await request(url + '/publish', { body: ready })
  m = await get('meeting', id)
  assert.equal(m.status, 'published')
  assert.deepEqual(m.rows, raw)
  assert.deepEqual(
    all('task')
      .filter((t) => t.mid === id)
      .map((t) => t.owner)
      .sort(),
    ['b', 'c'],
  )
})

test('F-403 #28 · 同名、停用、指代和设备身份无法自动派发，手选目录身份可独立发布', async () => {
  const { url, raw, draft, id } = await meeting(
    'ambiguous',
    '说话人A：安排同名明天提交清单。\n说话人B：请停用者明天发出方案。\n说话人C：甲明天负责整理交接。\n说话人B：我会明天联系乙。',
  )
  assert.deepEqual(
    draft.items.map((i) => i.owner),
    ['', '', '', ''],
  )
  const evidence = speakerEvidence(draft)
  const modelItems = draft.items.map((i) => ({ ...i, owner: 'a' }))
  assert.deepEqual(
    normalize(modelItems, raw, directory, [], evidence).map((i) => i.owner),
    ['', '', '', ''],
  )
  assert.deepEqual(
    rules(raw, day(), directory, [], evidence).items.map((i) => i.owner),
    ['', '', '', ''],
  )
  for (const [index, owner] of [
    [0, 'same-1'],
    [1, 'disabled'],
  ]) {
    const m = await get('meeting', id)
    m.items[index].owner = owner
    await put('meeting', m)
    const result = await request(url + '/publish', { body: await request(url), expected: 400 })
    assert.match(result.error, /未核实的共麦原文/)
  }
  const ready = await request(url)
  ready.items[0].ownerConfirmed = true
  for (const i of ready.items.slice(1)) i.state = 'hold'
  await request(url + '/draft', { body: ready })
  await request(url + '/publish', { body: await request(url) })
  assert.deepEqual(
    all('task')
      .filter((t) => t.mid === id)
      .map((t) => t.owner),
    ['same-1'],
  )
})

test('F-403 #28 · 从同段不同指派短句中定位任务，合派和含混陈述留空', () => {
  const rows = [
    { id: 'one', speaker: 'Speaker A', text: '安排乙写报告、丙跟客户' },
    { id: 'two', speaker: 'Speaker B', text: '乙、丙负责处理工单' },
  ]
  const speaker = speakerEvidence({ rows })
  const draft = rules(rows, '2026-12-28', directory, [], speaker)
  assert.deepEqual(
    draft.items.map((i) => i.owner),
    ['b', 'c', ''],
  )
  const model = normalize(
    [
      { kind: 'task', title: '跟客户', refs: ['one'], owner: 'a' },
      { kind: 'task', title: '处理工单', refs: ['two'], owner: 'b' },
    ],
    rows,
    directory,
    [],
    speaker,
  )
  assert.deepEqual(
    model.map((i) => i.owner),
    ['c', ''],
  )
})
