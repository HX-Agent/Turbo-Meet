import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createHash } from 'node:crypto'

fs.mkdirSync('.cache', { recursive: true })
const cache = fs.realpathSync('.cache')
const dataDir = fs.mkdtempSync(path.join(cache, 'monthly-attendance-'))
Object.assign(process.env, {
  DATA_DIR: dataDir,
  AMEET_SERVER: '0',
  AMEET_INTERNET_TRIAL: '0',
  DEMO: 'true',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
})

const { app } = await import('../server/api.js')
const { seed, listFor } = await import('../server/domain.js')
const { db, get, put, userToken } = await import('../server/db.js')
const { wav } = await import('../server/audio.ts')
const { extractMeetingAttendanceFacts, queryMonthlyDetails } =
  await import('../server/monthly-attendance.ts')
await seed()
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
after(async () => {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  const resolvedDataDir = fs.realpathSync(dataDir)
  assert.equal(path.dirname(resolvedDataDir), cache)
  fs.rmSync(resolvedDataDir, { recursive: true })
})

async function request(route, body, auth = '', expected = 200) {
  const headers = auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }
  const isForm = body instanceof FormData
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
    headers: isForm ? headers : { ...headers, 'Content-Type': 'application/json' },
    method: body === undefined ? 'GET' : 'POST',
    body: isForm ? body : JSON.stringify(body),
  })
  const result = await response.json()
  assert.equal(response.status, expected, `${route} ${JSON.stringify(result)}`)
  return route === 'login' ? response.headers.get('set-cookie').split(';')[0] : result
}

const [host, member, outsider] = await Promise.all(
  ['u0', 'u1', 'u5'].map((uid) => request('login', { uid })),
)
const agent = 'Bearer ' + (await userToken('u0', 'agent'))
const minute = 60000
const hour = 60 * minute
const started = Date.parse('2026-03-10T09:00:00+08:00')
const directory = ['u0', 'u1', 'u2', 'u3', 'u4'].map((id) => ({ id }))
const session = (subject_id, joined_ms = started, left_ms = started + hour, sid = subject_id) => ({
  sid,
  subject_id,
  joined_ms,
  left_ms,
})
const role = (fields) => ({
  roleId: 'role-A',
  label: '角色 A',
  candidateUids: [],
  mappedUid: null,
  confidence: 'unknown',
  status: 'unverified',
  ...fields,
})
const review = (fields) => ({
  version: 1,
  sharedTrackIds: [],
  roles: [],
  segments: {},
  history: [],
  ...fields,
})

async function schedule(project_id, auth = host) {
  return (
    await request('meetings', { title: project_id, project_id, participants: ['u1', 'u2', 'u3'] }, auth)
  ).id
}

async function meeting(project, attendees = [], fields = {}) {
  const mid = await schedule(project)
  const m = {
    ...(await get('meeting', mid)),
    status: 'published',
    start: started,
    started,
    ended: started + hour,
    ...fields,
  }
  await put('meeting', m)
  for (const entry of attendees) {
    const row = typeof entry === 'string' ? session(entry, m.started, m.ended) : entry
    await db
      .prepare(
        'INSERT INTO attendance_sessions(meeting_id,sid,subject_id,joined_ms,left_ms,last_seen_ms) VALUES(?,?,?,?,?,?)',
      )
      .run(m.id, row.sid, row.subject_id, row.joined_ms, row.left_ms, row.last_seen_ms ?? null)
  }
  return m
}

const query = (project, options = {}, details = true, auth = host) =>
  request(
    `stats/monthly${details ? '/details' : ''}?` +
      new URLSearchParams({ month: '2026-03', project, ...options }),
    undefined,
    auth,
  )

function assertTotals(result, meetingCount, durationMs, participantVisits, personMs, carriedCount = 0) {
  assert.equal(result.timezone, 'Asia/Shanghai')
  assert.equal(result.policyVersion, 'f405.v1')
  assert.deepEqual(result.verified, {
    meetingCount,
    durationMs,
    participantVisits,
    personMs,
    carriedCount,
    verifiedRowCount: meetingCount + carriedCount,
  })
  assert.equal(JSON.stringify(result).match(/"(?:\w*(?:rate|amount|cost|efficien)\w*)"\s*:/i), null)
}

test('#32 uses connected users, merges interval evidence and ignores invitations, guests and zero overlap', () => {
  const facts = extractMeetingAttendanceFacts(
    {
      started,
      ended: started + hour,
      participants: ['u0', 'u4'],
      rsvp: { u4: 'accepted' },
      attendanceFacts: { sharedDeviceSubjectIds: ['u2'] },
    },
    [
      session('u1', String(started - minute), String(started + 20 * minute), 'first'),
      session('u1', started + 10 * minute, started + 35 * minute, 'second'),
      session('u1', started + 40 * minute, null, 'reconnect'),
      {
        ...session('u1', started + 40 * minute, null, 'observed'),
        last_seen_ms: String(started + 45 * minute),
      },
      session('u2'),
      session('guest-12'),
      session('rec-01'),
      session('u3', started - minute, started, 'no-overlap'),
      session('u4', started, started, 'zero-length'),
    ],
    directory,
  )
  assert.deepEqual(facts.verifiedFacts, [
    {
      uid: 'u1',
      status: 'verified',
      source: 'attendance_sessions',
      sources: ['attendance_sessions'],
      onlineMs: 40 * minute,
    },
  ])
  assert.deepEqual(
    facts.pendingFacts.map(({ kind, status, subjectId }) => ({ kind, status, subjectId })),
    [{ kind: 'shared_device', status: 'pending_verification', subjectId: 'u2' }],
  )
  assert.equal(facts.guestConnections, 1)
  assert.equal(facts.incompleteSessions, 3)
})

test('#32 associates shared tracks with their connected account, never through candidate hints', () => {
  const m = {
    started,
    ended: started + hour,
    speakerReview: review({
      sharedTrackIds: ['shared'],
      roles: [role({ trackId: 'shared', candidateUids: ['u2', 'u4'] })],
    }),
  }
  for (const ownerField of ['uid', 'userId', 'subjectId']) {
    const media = [
      { id: 'shared', [ownerField]: 'u1' },
      { id: 'separate', uid: 'u2' },
    ]
    const facts = extractMeetingAttendanceFacts({ ...m, media }, [session('u1'), session('u2')], directory)
    assert.deepEqual(facts.verifiedUids, ['u2'])
    assert.deepEqual(
      facts.pendingFacts.filter((f) => f.kind === 'shared_device').map((f) => f.subjectId),
      ['u1'],
    )
  }
  const anonymousMedia = [{ trackId: 'shared' }]
  const single = extractMeetingAttendanceFacts(
    { ...m, media: anonymousMedia },
    [session('u1'), session('u1', started, started + hour, 'reconnect')],
    directory,
  )
  assert.deepEqual(single.verifiedUids, [])
  assert.equal(single.pendingFacts[0].subjectId, 'u1')
  const ambiguous = extractMeetingAttendanceFacts(
    { ...m, media: anonymousMedia },
    [session('u1'), session('u2')],
    directory,
  )
  assert.deepEqual(ambiguous.verifiedUids, ['u1', 'u2'])
  assert.equal(ambiguous.pendingFacts[0].trackId, 'shared')

  const confirmed = extractMeetingAttendanceFacts(
    {
      ...m,
      media: [{ id: 'shared', uid: 'u1' }],
      attendanceFacts: { sharedDeviceSubjectIds: ['u1'] },
      speakerReview: review({
        sharedTrackIds: ['shared'],
        roles: [role({ trackId: 'shared', mappedUid: 'u1', status: 'verified' })],
        segments: { s: { segmentId: 's', mappedUid: 'u3', status: 'verified' } },
      }),
    },
    [session('u1')],
    directory,
  )
  assert.deepEqual(confirmed.verifiedUids, ['u1', 'u3'])
  assert.ok(confirmed.verifiedFacts.every((f) => f.source === 'speaker_review'))
  assert.deepEqual(confirmed.pendingFacts, [])

  const resolvedTrack = extractMeetingAttendanceFacts(
    {
      ...m,
      media: [{ id: 'shared', uid: 'u1' }],
      speakerReview: review({
        sharedTrackIds: ['shared'],
        roles: [role({ trackId: 'shared', mappedUid: 'u2', status: 'verified' })],
      }),
    },
    [session('u1')],
    directory,
  )
  assert.deepEqual(resolvedTrack.verifiedUids, ['u2'])
  assert.deepEqual(resolvedTrack.pendingFacts, [])
})

test('#32 host-only fact patches atomically store actor, time, reason and exclusion', async () => {
  const project = 'manual-facts'
  const m = await meeting(project, ['u1', 'u2', 'u3'], {
    media: [{ id: 'shared', uid: 'u1' }],
    speakerReview: review({
      sharedTrackIds: ['shared'],
      roles: [role({ trackId: 'shared', candidateUids: ['u1'] })],
    }),
  })
  await put('user', { id: 'disabled-attendee', name: 'Disabled', disabled: true })
  const route = `meetings/${m.id}/attendance-facts`
  const patch = {
    rev: m.rev,
    reason: '核对现场签到',
    sharedDeviceSubjectIds: ['u1', 'u3'],
    manualAttendees: [
      { uid: 'u1', status: 'verified', by: 'forged', at: 0 },
      { uid: 'u2', status: 'excluded' },
      { uid: 'u3', status: 'verified' },
      { uid: 'u4', status: 'verified' },
    ],
  }
  await request(route, { ...patch, reason: '   ' }, host, 400)
  await request(route, patch, member, 404)
  await request(route, patch, agent, 403)
  await request(route, { ...patch, rev: m.rev - 1 }, host, 409)
  await request(
    route,
    { ...patch, manualAttendees: [{ uid: 'disabled-attendee', status: 'verified' }] },
    host,
    400,
  )
  await request(route, { ...patch, actualEndMs: started }, host, 400)
  const before = Date.now()
  const writes = await Promise.allSettled([request(route, patch, host), request(route, patch, host)])
  const [success] = writes.filter((result) => result.status === 'fulfilled')
  const [failure] = writes.filter((result) => result.status === 'rejected')
  assert.match(failure.reason.message, /内容已被更新/)
  const saved = success.value
  assert.equal(saved.rev, m.rev + 1)
  assert.equal(saved.attendanceFacts.manualAttendees.length, 4)
  for (const fact of saved.attendanceFacts.manualAttendees) {
    assert.equal(fact.by, 'u0')
    assert.equal(fact.reason, patch.reason)
    assert.ok(fact.at >= before && fact.at <= Date.now())
  }
  const detail = await request(`meetings/${m.id}`, undefined, host)
  assert.deepEqual(detail.attendanceFacts, saved.attendanceFacts)
  assert.equal(
    detail.audit.filter((entry) => entry.action === '更新出席核实事实' && entry.by === 'u0').length,
    1,
  )
  const { rows } = await query(project)
  const [row] = rows
  assert.equal(row.status, 'verified')
  assert.deepEqual(row.pendingFacts, [])
  assert.deepEqual(
    row.verifiedFacts.map((fact) => fact.uid),
    ['u1', 'u3', 'u4'],
  )
  assert.equal(row.verifiedFacts[0].source, 'manual')
  assert.equal(row.verifiedFacts[0].reason, patch.reason)
  assert.deepEqual(row.excludedFacts, [saved.attendanceFacts.manualAttendees[1]])
})

test('#33 verifies the 60-minute, three-person baseline and A46 excludes plan-only and invite-only meetings', async () => {
  await meeting('baseline', ['u0', 'u1', 'u2'])
  assertTotals(await query('baseline', {}, false), 1, hour, 3, 3 * hour)

  await meeting('A46', ['u0', 'u1', 'u2', 'u3'])
  const reconnect = await meeting(
    'A46',
    [
      session('u1', started, started + 10 * minute),
      session('u1', started + 8 * minute, started + 30 * minute, 'second-device'),
      session('u2', started, started + 30 * minute),
    ],
    { ended: started + 30 * minute },
  )
  const planOnly = await meeting('A46', [session('u1')], { started: null, ended: null, duration: 60 })
  const invitesOnly = await meeting('A46', [], { rsvp: { u1: 'accepted' }, duration: 60 })
  const result = await query('A46')
  assertTotals(result, 2, 90 * minute, 6, 5 * hour)
  assert.equal(result.pending.meetingCount, 2)
  assert.deepEqual(result.rows.find((row) => row.mid === planOnly.id).reasons, ['missing_duration'])
  assert.deepEqual(result.rows.find((row) => row.mid === invitesOnly.id).reasons, ['missing_attendance'])
  assert.equal(result.rows.find((row) => row.mid === reconnect.id).participantVisits, 2)
})

test('#33 Shanghai month slices preserve exact milliseconds, person time and the start-month visits', async () => {
  const from = Date.parse('2026-03-31T23:30:00+08:00')
  const to = from + hour
  await meeting('cross-month', ['u1', 'u2'], { started: from, ended: to })
  assertTotals(await query('cross-month'), 1, 30 * minute, 2, hour)
  assertTotals(await query('cross-month', { month: '2026-04' }), 0, 30 * minute, 0, hour, 1)

  const end = Date.parse('2026-06-01T00:00:00.017+08:00')
  await meeting('many-months', ['u1', 'u2'], { started: from + 3, ended: end })
  const [mar, apr, may, jun, jul] = await Promise.all(
    ['03', '04', '05', '06', '07'].map((mm) => query('many-months', { month: `2026-${mm}` })),
  )
  assertTotals(mar, 1, 30 * minute - 3, 2, hour - 6)
  assertTotals(apr, 0, 30 * 24 * hour, 0, 60 * 24 * hour, 1)
  assertTotals(may, 0, 31 * 24 * hour, 0, 62 * 24 * hour, 1)
  assertTotals(jun, 0, 17, 0, 34, 1)
  assertTotals(jul, 0, 0, 0, 0)
  assert.equal(
    [mar, apr, may, jun, jul].reduce((sum, result) => sum + result.verified.durationMs, 0),
    end - from - 3,
  )
  assert.equal(
    [mar, apr, may, jun, jul].reduce((sum, result) => sum + result.verified.personMs, 0),
    2 * (end - from - 3),
  )

  const boundary = Date.parse('2026-04-01T00:00:00+08:00')
  await meeting('exact-boundary', ['u1'], { started: from, ended: boundary })
  assert.equal((await query('exact-boundary', { month: '2026-04' })).rows.length, 0)
  const empty = queryMonthlyDetails([], new Map(), [], { uid: 'u0', month: '0099-12' })
  assert.equal(empty.nextMonthStartMs, Date.parse('0100-01-01T00:00:00+08:00'))
})

test('#32 import digests use original audio bytes or normalized text and deduplicate within a visible project', async () => {
  const audio = Buffer.concat([wav(6400), Buffer.alloc(6400)])
  const otherAudio = Buffer.from(audio)
  otherAudio[100] = 1
  const audioBody = (bytes, filename, text) => {
    const body = new FormData()
    body.set('audio', new Blob([bytes], { type: 'audio/wav' }), filename)
    body.set('text', text)
    body.set('consent', 'true')
    return body
  }
  let created = 0
  async function importMeeting(project, body, auth = host, start = started) {
    const mid = await schedule(project, auth)
    await request(`meetings/${mid}/import`, body, auth)
    const imported = await get('meeting', mid)
    await put('meeting', { ...imported, created: started + created++, status: 'published', start })
    await request(
      `meetings/${mid}/attendance-facts`,
      {
        rev: imported.rev,
        reason: '核对录音时段和人员',
        actualStartMs: start,
        actualEndMs: start + hour,
        manualAttendees: [{ uid: 'u1', status: 'verified' }],
      },
      auth,
    )
    return { mid, digest: imported.importDigest }
  }

  const canonical = await importMeeting('import-audio', audioBody(audio, 'source.wav', 'first'))
  const duplicate = await importMeeting('import-audio', audioBody(audio, 'renamed.wav', 'second'), member)
  const changed = await importMeeting('import-audio', audioBody(otherAudio, 'source.wav', 'first'))
  await importMeeting('other-project', audioBody(audio, 'source.wav', 'first'))
  assert.equal(canonical.digest, createHash('sha256').update(audio).digest('hex'))
  assert.equal(duplicate.digest, canonical.digest)
  assert.notEqual(changed.digest, canonical.digest)
  const audioStats = await query('import-audio', {}, true, member)
  assertTotals(audioStats, 2, 2 * hour, 2, 2 * hour)
  assertTotals(await query('other-project'), 1, hour, 1, hour)
  const onlyDuplicate = await query('import-audio', { mid: duplicate.mid }, true, member)
  assert.deepEqual(onlyDuplicate.rows[0].reasons, ['duplicate_import'])
  assertTotals(onlyDuplicate, 0, 0, 0, 0)

  const text = 'Speaker: office notes\nDecision: approve'
  const one = await importMeeting('import-text', { text, consent: true })
  const two = await importMeeting(
    'import-text',
    { text: ' Speaker: office   notes \r\n\r\n Decision: approve ', consent: true },
    host,
    Date.parse('2026-04-08T09:00:00+08:00'),
  )
  assert.equal(one.digest, createHash('sha256').update(text).digest('hex'))
  assert.equal(two.digest, one.digest)
  assertTotals(await query('import-text'), 1, hour, 1, hour)
  const april = await query('import-text', { month: '2026-04' })
  assertTotals(april, 0, 0, 0, 0)
  assert.deepEqual(april.rows[0].reasons, ['duplicate_import'])

  const partialMid = await schedule('import-partial-time')
  await request(`meetings/${partialMid}/import`, { text, consent: true }, host)
  const partial = await get('meeting', partialMid)
  await put('meeting', { ...partial, status: 'published', start: started })
  await request(
    `meetings/${partialMid}/attendance-facts`,
    {
      rev: partial.rev,
      reason: '仅确认实际开始时间和出席成员',
      actualStartMs: started,
      manualAttendees: [{ uid: 'u1', status: 'verified' }],
    },
    host,
  )
  const partialStats = await query('import-partial-time')
  assertTotals(partialStats, 0, 0, 0, 0)
  assert.deepEqual(partialStats.rows[0].reasons, ['missing_duration'])
})

test('#34 month, project, meeting and status filters agree and enforce access and list projection', async () => {
  const project = 'access-and-filter'
  const m = await meeting(project, [], {
    attendanceFacts: {
      manualAttendees: [{ uid: 'u1', status: 'verified', by: 'u0', at: started, reason: '线下出席' }],
    },
  })
  const pending = await meeting(project, [])
  const revoked = await meeting(project, ['u1'], { blocked: ['u1'] })
  const privateDraft = await meeting(project, ['u1'], { status: 'review' })
  for (const fields of [
    { status: 'scheduled' },
    { status: 'live' },
    { status: 'processing' },
    { status: 'cancelled' },
    { example: true },
    { purged: true },
  ]) {
    await meeting(project, ['u1'], fields)
  }
  await meeting('another-project', ['u1'])
  const options = [
    {},
    { status: 'verified' },
    { status: 'pending' },
    { mid: m.id },
    { mid: m.id, status: 'pending' },
    { month: '2026-04' },
  ]
  for (const filters of options) {
    const details = await query(project, filters, true, member)
    const { rows, ...stats } = details
    assert.deepEqual(await query(project, filters, false, member), stats)
    assertTotals(
      stats,
      rows.filter((r) => r.status === 'verified' && r.startsInMonth).length,
      rows.reduce((sum, r) => sum + r.sliceDurationMs, 0),
      rows.reduce((sum, r) => sum + r.participantVisits, 0),
      rows.reduce((sum, r) => sum + r.personMs, 0),
    )
    assert.equal(stats.pending.meetingCount, rows.filter((r) => r.status === 'pending').length)
  }
  const mids = async (filters, auth = member) =>
    (await query(project, filters, true, auth)).rows.map((r) => r.mid).sort()
  assert.deepEqual(await mids({}), [m.id, pending.id].sort())
  assert.deepEqual(await mids({ status: 'verified' }), [m.id])
  assert.deepEqual(await mids({ status: 'pending' }), [pending.id])
  assert.deepEqual(await mids({ mid: revoked.id }), [])
  assert.deepEqual(await mids({ mid: privateDraft.id }), [])
  assert.deepEqual(await mids({ mid: m.id }, outsider), [])
  assert.deepEqual(await mids({}, host), [m.id, pending.id, revoked.id, privateDraft.id].sort())
  const listed = (await listFor('u0')).find((row) => row.id === m.id)
  assert.ok(listed)
  assert.equal(Object.hasOwn(listed, 'attendanceFacts'), false)
  assert.equal(
    Object.hasOwn(await request(`meetings/${m.id}`, undefined, member), 'attendanceFacts'),
    false,
  )
  await request('stats/monthly?month=2026-13', undefined, host, 400)
  await request('stats/monthly/details?status=unknown', undefined, host, 400)
  await request('stats/monthly/details', undefined, agent, 403)
})
