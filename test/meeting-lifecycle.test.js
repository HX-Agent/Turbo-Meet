import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ameet-lifecycle-'))
process.env.DATA_DIR = dir
process.env.DEMO = 'true'
process.env.BASE_URL = 'http://127.0.0.1:3860'

const {
  MIN_AUTO_CANCEL_WAIT_MS,
  EMPTY_END_GRACE_MS,
  hasSubstantiveMeeting,
  lastParticipantDepartureMs,
  evaluateEmptyMeeting,
  evaluateSoloAutoClose,
} = await import('../server/meeting-lifecycle.ts')
const { db, atomic, get, all, update, userToken } = await import('../server/db.js')
const { seed, create, setProcessing, cancelLiveMeeting } = await import('../server/domain.js')
const { computeMonthlyStats } = await import('../server/monthly-attendance.ts')
const { app } = await import('../server/api.js')

await atomic(seed)
const server = app.listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
const base = 'http://127.0.0.1:' + server.address().port + '/api/meetings/'
const auth = { cookie: 'ameet=' + (await userToken('u0')) }
const member = { cookie: 'ameet=' + (await userToken('u1')) }
const token = { authorization: 'Bearer ' + (await userToken('u0', 'agent')) }

async function req(mid, suffix, body, headers = auth, expected = 200) {
  const res = await fetch(base + mid + suffix, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  assert.equal(res.status, expected)
  return res.json()
}

test.after(() => {
  server.close()
  db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('空会未满 10 分钟时不自动取消，满 10 分钟且空房满 3 分钟才自动取消', () => {
  const started = 1_700_000_000_000
  const meeting = { id: 'm1', status: 'live', started, rows: [], media: [] }
  const soloAttendance = [
    { subject_id: 'u0', joined_ms: started, left_ms: started + 60_000, last_seen_ms: started + 60_000 },
    { subject_id: 'rec-bot', joined_ms: started, left_ms: started + 120_000 },
  ]
  assert.equal(hasSubstantiveMeeting(meeting, soloAttendance), false)

  // 开会仅 5 分钟，即使空房已 4 分钟也不提前取消
  const d1 = evaluateEmptyMeeting({
    meeting,
    attendanceRows: soloAttendance,
    emptySinceMs: started + 60_000,
    nowMs: started + 5 * 60_000,
  })
  assert.deepEqual(d1, { action: 'wait', reason: 'within_initial_window' })

  // 刚满 10 分钟，但空房仅 1 分钟，仍需等待 3 分钟空房缓冲
  const d2 = evaluateEmptyMeeting({
    meeting,
    attendanceRows: soloAttendance,
    emptySinceMs: started + 9 * 60_000,
    nowMs: started + MIN_AUTO_CANCEL_WAIT_MS,
  })
  assert.deepEqual(d2, { action: 'wait', reason: 'grace_period' })

  // 满 10 分钟且空房满 3 分钟 → 自动取消
  const d3 = evaluateEmptyMeeting({
    meeting,
    attendanceRows: soloAttendance,
    emptySinceMs: started + 60_000,
    nowMs: started + MIN_AUTO_CANCEL_WAIT_MS,
  })
  assert.deepEqual(d3, { action: 'cancel', reason: 'empty_unattended' })
})

test('有效会议全员退出满 3 分钟自动结束，并按最后离会时刻扣除空等时间', () => {
  const started = 1_700_000_000_000
  const meeting = { id: 'm2', status: 'live', started, rows: [], media: [] }
  const twoPeople = [
    { subject_id: 'u0', joined_ms: started, left_ms: started + 12 * 60_000 },
    { subject_id: 'u1', joined_ms: started + 30_000, left_ms: started + 15 * 60_000 },
    { subject_id: 'rec-1', joined_ms: started, left_ms: started + 18 * 60_000 },
  ]
  assert.equal(hasSubstantiveMeeting(meeting, twoPeople), true)
  const emptySinceMs = started + 15 * 60_000 + 5_000

  // 空房未满 3 分钟继续等待
  const waiting = evaluateEmptyMeeting({
    meeting,
    attendanceRows: twoPeople,
    emptySinceMs,
    nowMs: emptySinceMs + EMPTY_END_GRACE_MS - 1_000,
  })
  assert.deepEqual(waiting, { action: 'wait', reason: 'grace_period' })

  // 空房满 3 分钟 → 自动结束，endedAt 取最后一位真实参会人（u1）离开时刻，不含 rec-1 和空等 3 分钟
  const ended = evaluateEmptyMeeting({
    meeting,
    attendanceRows: twoPeople,
    emptySinceMs,
    nowMs: emptySinceMs + EMPTY_END_GRACE_MS,
  })
  assert.deepEqual(ended, {
    action: 'end',
    reason: 'empty_after_meeting',
    endedAt: started + 15 * 60_000,
  })
  assert.equal(
    lastParticipantDepartureMs(meeting, twoPeople, emptySinceMs),
    started + 15 * 60_000,
  )
})

test('单人但已有笔记或音轨属于有效会议，满 3 分钟空房自动结束不误取消', () => {
  const started = 1_700_000_000_000
  const withNote = {
    id: 'm3',
    status: 'live',
    started,
    rows: [{ id: 'r1', text: '记录决定' }],
    media: [],
  }
  const withAudio = {
    id: 'm4',
    status: 'live',
    started,
    rows: [],
    media: [{ id: 't1', speaker: '林知远', offset: 0 }],
  }
  assert.equal(hasSubstantiveMeeting(withNote, []), true)
  assert.equal(hasSubstantiveMeeting(withAudio, []), true)

  const emptySinceMs = started + 2 * 60_000
  const d = evaluateEmptyMeeting({
    meeting: withNote,
    attendanceRows: [],
    emptySinceMs,
    nowMs: emptySinceMs + EMPTY_END_GRACE_MS,
  })
  assert.deepEqual(d, { action: 'end', reason: 'empty_after_meeting', endedAt: emptySinceMs })
})

test('单人静默超时决策：无内容自动取消，有内容按最后活跃时刻结束', () => {
  const started = 1_700_000_000_000
  const nowMs = started + 20 * 60_000
  const emptyMeeting = { id: 'm5', status: 'live', started, rows: [], media: [] }
  assert.deepEqual(evaluateSoloAutoClose({ meeting: emptyMeeting, attendanceRows: [], nowMs }), {
    action: 'cancel',
    reason: 'solo_idle_unattended',
  })

  const activeMeeting = { id: 'm6', status: 'live', started, rows: [{ id: 'r1', text: '要点' }], media: [] }
  const lastActiveMs = started + 4 * 60_000
  assert.deepEqual(
    evaluateSoloAutoClose({ meeting: activeMeeting, attendanceRows: [], nowMs, lastActiveMs }),
    { action: 'end', reason: 'solo_idle_timeout', endedAt: lastActiveMs },
  )
})

test('领域层精准结束时间、空会取消不入月度统计，以及 auto-close 权限边界', async () => {
  const m1 = await atomic(() =>
    create({ title: '空会取消测试', project_id: '自动生命周期测试', participants: ['u1'], record: false }, 'u0'),
  )
  m1.status = 'live'
  m1.started = Date.now() - 15 * 60_000
  await update(m1, false)

  // auto-close 权限拦截：普通参会人 404，个人令牌 403，未登录 401，非法参数 400
  await req(m1.id, '/auto-close', {}, member, 404)
  await req(m1.id, '/auto-close', {}, token, 403)
  await req(m1.id, '/auto-close', {}, {}, 401)
  await req(m1.id, '/auto-close', { lastActiveMs: -1 }, auth, 400)

  // 取消后不计入月度统计，且产生审计与站内通知
  await atomic(() => cancelLiveMeeting(get('meeting', m1.id), 'system', '空会超时自动取消'))
  const cancelled = get('meeting', m1.id)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.ended, undefined)
  assert.ok(all('audit').some((a) => a.mid === m1.id && a.action.includes('空会超时自动取消')))
  assert.ok(all('notice').some((n) => n.mid === m1.id && n.uid === 'u0' && n.title.includes('自动取消')))

  const month = new Date(Date.now() + 28_800_000).toISOString().slice(0, 7)
  const stats = computeMonthlyStats([cancelled], new Map(), [], {
    month,
    project: '自动生命周期测试',
  })
  assert.equal(stats.verified.meetingCount, 0)
  assert.equal(stats.pending.meetingCount, 0)

  // setProcessing 支持按精确最后离会时刻落盘
  const m2 = await atomic(() =>
    create({ title: '精准结束时间测试', project_id: '自动生命周期测试', participants: ['u1'], record: false }, 'u0'),
  )
  m2.status = 'live'
  m2.started = Date.now() - 10 * 60_000
  await update(m2, false)
  const expectedEnd = m2.started + 6 * 60_000
  await atomic(() => setProcessing(get('meeting', m2.id), expectedEnd))
  const ended = get('meeting', m2.id)
  assert.equal(ended.status, 'processing')
  assert.equal(ended.ended, expectedEnd)
})
