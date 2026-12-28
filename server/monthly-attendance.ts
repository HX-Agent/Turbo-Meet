import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { z } from 'zod'

export const ENTERPRISE_TIMEZONE = 'Asia/Shanghai'
export const STATS_POLICY_VERSION = 'f405.v1'

const assert = (ok: unknown, message: string, status = 400): void => {
  if (!ok) throw Object.assign(new Error(message), { status })
}

const uidSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/)
const subjectSchema = z.string().trim().min(1).max(128)
const reasonSchema = z.string().trim().min(1).max(600)
const confidenceSchema = z.enum(['high', 'medium', 'low', 'unknown'])
const reviewStatusSchema = z.enum(['unverified', 'verified', 'unknown', 'conflict'])
const msSchema = z.number().int().min(946656000000).max(4102416000000)

export type DirectoryUser = { id: string; name?: string; disabled?: boolean }
export type SessionRow = {
  sid?: string
  subject_id: string
  joined_ms?: number | string | null
  left_ms?: number | string | null
  last_seen_ms?: number | string | null
  joined_event?: string | null
  left_event?: string | null
}
export type MeetingLike = {
  id: string
  host: string
  status?: string
  project_id?: string
  title?: string
  start?: number
  started?: number
  ended?: number
  created?: number
  rev?: number
  example?: boolean
  purged?: boolean
  blocked?: string[]
  participants?: string[]
  imported?: boolean
  importDigest?: string
  media?: Array<{ id?: string; trackId?: string; uid?: string; userId?: string; subjectId?: string }>
  attendanceFacts?: unknown
  speakerReview?: unknown
}

export const manualAttendeeSchema = z.object({
  uid: uidSchema,
  status: z.enum(['verified', 'excluded']),
  by: z.string().min(1),
  at: z.number().int(),
  reason: reasonSchema,
})
export const attendanceFactsHistorySchema = z.object({
  at: z.number().int(),
  by: z.string().min(1),
  action: z.enum([
    'set_actual_time',
    'mark_shared_device',
    'unmark_shared_device',
    'verify_attendee',
    'exclude_attendee',
    'remove_manual_attendee',
  ]),
  reason: reasonSchema,
  uid: subjectSchema.optional(),
})
export const attendanceFactsSchema = z.object({
  actualStartMs: msSchema.nullable().optional(),
  actualEndMs: msSchema.nullable().optional(),
  sharedDeviceSubjectIds: z.array(subjectSchema).max(200).default([]),
  manualAttendees: z.array(manualAttendeeSchema).max(500).default([]),
  history: z.array(attendanceFactsHistorySchema).max(2000).default([]),
})
export type AttendanceFacts = z.infer<typeof attendanceFactsSchema>
export type ManualAttendee = z.infer<typeof manualAttendeeSchema>

export const attendanceFactsPatchSchema = z.object({
  rev: z.number().int(),
  reason: reasonSchema,
  actualStartMs: msSchema.nullable().optional(),
  actualEndMs: msSchema.nullable().optional(),
  sharedDeviceSubjectIds: z.array(subjectSchema).max(200).optional(),
  manualAttendees: z
    .array(z.object({ uid: uidSchema, status: z.enum(['verified', 'excluded']) }))
    .max(100)
    .optional(),
  removeManualUids: z.array(uidSchema).max(100).optional(),
})
export type AttendanceFactsPatch = z.infer<typeof attendanceFactsPatchSchema>

// F-403 read-only contract. Never import F-403 modules: parse defensively at runtime.
export const speakerReviewSchema = z.object({
  version: z.literal(1),
  sharedTrackIds: z.array(z.string()).default([]),
  roles: z
    .array(
      z.object({
        roleId: z.string(),
        label: z.string().default(''),
        trackId: z.string().nullable().optional(),
        candidateUids: z.array(z.string()).default([]),
        mappedUid: z.string().nullable().default(null),
        confidence: confidenceSchema.default('unknown'),
        status: reviewStatusSchema.default('unverified'),
        verifiedBy: z.string().optional(),
        verifiedAt: z.number().optional(),
        note: z.string().optional(),
      }),
    )
    .default([]),
  segments: z
    .record(
      z.string(),
      z.object({
        segmentId: z.string(),
        originalSpeaker: z.string().default(''),
        roleId: z.string().nullable().default(null),
        mappedUid: z.string().nullable().default(null),
        confidence: confidenceSchema.default('unknown'),
        status: reviewStatusSchema.default('unverified'),
        verifiedBy: z.string().optional(),
        verifiedAt: z.number().optional(),
      }),
    )
    .default({}),
})
export type SpeakerReview = z.infer<typeof speakerReviewSchema>

export type AttendanceFactSource = 'attendance_sessions' | 'speaker_review' | 'manual'
export type VerifiedAttendanceFact = {
  uid: string
  status: 'verified'
  source: AttendanceFactSource
  sources: AttendanceFactSource[]
  roleId?: string
  by?: string
  at?: number
  reason?: string
  onlineMs?: number
}
export type PendingReason =
  'missing_duration' | 'missing_attendance' | 'shared_device' | 'unverified_role' | 'duplicate_import'
export type PendingAttendanceFact = {
  kind: 'shared_device' | 'unverified_role'
  status: 'pending_verification'
  subjectId?: string
  trackId?: string
  roleId?: string
  label?: string
  candidateUids?: string[]
  reason: string
}
export type ExtractedAttendanceFacts = {
  actualStartMs: number | null
  actualEndMs: number | null
  durationMs: number | null
  verifiedUids: string[]
  verifiedFacts: VerifiedAttendanceFact[]
  excludedUids: string[]
  excludedFacts: ManualAttendee[]
  pendingFacts: PendingAttendanceFact[]
  guestConnections: number
  incompleteSessions: number
  intervalsByUid: Array<{ uid: string; intervals: Array<[number, number]>; ms: number }>
  storage: AttendanceFacts
}

export type MonthlyQuery = {
  uid: string
  month: string
  project?: string
  mid?: string
  status?: 'all' | 'verified' | 'pending'
}
export type MonthlyRow = {
  mid: string
  title: string
  project_id: string
  status: 'verified' | 'pending'
  startsInMonth: boolean
  carriedOver: boolean
  actualStartMs: number | null
  actualEndMs: number | null
  sliceDurationMs: number
  verifiedAttendeeCount: number
  participantVisits: number
  personMs: number
  reasons: PendingReason[]
  verifiedFacts: VerifiedAttendanceFact[]
  excludedFacts: ManualAttendee[]
  pendingFacts: PendingAttendanceFact[]
  guestConnections: number
  incompleteSessions: number
  importDigest?: string
  link: string
}
export type MonthlyStatsResult = {
  status: 'all' | 'verified' | 'pending'
  policyVersion: string
  timezone: string
  month: string
  project: string
  monthStartMs: number
  nextMonthStartMs: number
  verified: {
    meetingCount: number
    durationMs: number
    participantVisits: number
    personMs: number
    verifiedRowCount: number
    carriedCount: number
  }
  pending: {
    meetingCount: number
    reasons: Record<PendingReason, number>
  }
}
export type MonthlyDetailsResult = MonthlyStatsResult & {
  rows: MonthlyRow[]
}

const numOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null

// PostgreSQL returns bigint session timestamps as strings.
const sessionMs = (value: unknown): number | null =>
  numOrNull(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value)

const parseFacts = (value: unknown): AttendanceFacts => {
  const parsed = attendanceFactsSchema.safeParse(value ?? {})
  return parsed.success ? parsed.data : attendanceFactsSchema.parse({})
}

const parseReview = (value: unknown): SpeakerReview | null => {
  const parsed = speakerReviewSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

const isInternalUid = (uid: string, directory: Set<string>): boolean =>
  directory.has(uid) && !/^(rec-|guest-)/.test(uid) && !['system', 'office'].includes(uid)

export function activeDirectory(users: DirectoryUser[]): Set<string> {
  return new Set(users.filter((u) => !u.disabled).map((u) => u.id))
}

export function applyAttendanceFacts(
  meeting: MeetingLike,
  patch: unknown,
  actor: string,
  users: DirectoryUser[],
): AttendanceFacts {
  const input = attendanceFactsPatchSchema.parse(patch)
  assert(actor && actor.length <= 64, '操作者无效', 403)
  const parsed = parseFacts(meeting.attendanceFacts)
  const facts: AttendanceFacts = {
    ...parsed,
    sharedDeviceSubjectIds: [...parsed.sharedDeviceSubjectIds],
    manualAttendees: [...parsed.manualAttendees],
    history: [...parsed.history],
  }
  const at = Date.now()
  const directory = activeDirectory(users)
  const history = (action: AttendanceFacts['history'][number]['action'], uid?: string) =>
    facts.history.push({ at, by: actor, action, reason: input.reason, ...(uid ? { uid } : {}) })

  if (input.actualStartMs !== undefined || input.actualEndMs !== undefined) {
    if (input.actualStartMs !== undefined) facts.actualStartMs = input.actualStartMs
    if (input.actualEndMs !== undefined) facts.actualEndMs = input.actualEndMs
    const [start, end] = actualTimes(meeting, facts)
    assert(start == null || end == null || end > start, '实际结束时间必须晚于实际开始时间')
    history('set_actual_time')
  }

  if (input.sharedDeviceSubjectIds !== undefined) {
    const next = [...new Set(input.sharedDeviceSubjectIds)]
    const before = new Set(facts.sharedDeviceSubjectIds)
    const after = new Set(next)
    for (const subjectId of before) if (!after.has(subjectId)) history('unmark_shared_device', subjectId)
    for (const subjectId of after) if (!before.has(subjectId)) history('mark_shared_device', subjectId)
    facts.sharedDeviceSubjectIds = next
  }

  if (input.manualAttendees?.length) {
    for (const entry of input.manualAttendees) {
      assert(isInternalUid(entry.uid, directory), '请从内部目录选择有效的参会成员')
      facts.manualAttendees = facts.manualAttendees.filter((x) => x.uid !== entry.uid)
      facts.manualAttendees.push({
        uid: entry.uid,
        status: entry.status,
        by: actor,
        at,
        reason: input.reason,
      })
      history(entry.status === 'verified' ? 'verify_attendee' : 'exclude_attendee', entry.uid)
    }
  }

  if (input.removeManualUids?.length) {
    for (const uid of input.removeManualUids) {
      if (!facts.manualAttendees.some((x) => x.uid === uid)) continue
      facts.manualAttendees = facts.manualAttendees.filter((x) => x.uid !== uid)
      history('remove_manual_attendee', uid)
    }
  }

  assert(facts.history.length <= 2000, '核实记录过多，请联系管理员')
  return attendanceFactsSchema.parse(facts)
}

function actualTimes(meeting: MeetingLike, storage: AttendanceFacts) {
  const started = numOrNull(meeting.started)
  return [
    storage.actualStartMs === undefined ? started : storage.actualStartMs,
    storage.actualEndMs === undefined
      ? meeting.imported && started == null
        ? null
        : numOrNull(meeting.ended)
      : storage.actualEndMs,
  ] as const
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const sorted = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
  sorted.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = []
  for (const [a, b] of sorted) {
    const last = merged[merged.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }
  return merged
}

function intervalMs(intervals: Array<[number, number]>): number {
  return intervals.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0)
}

export function extractMeetingAttendanceFacts(
  meeting: MeetingLike,
  sessionRows: SessionRow[],
  users: DirectoryUser[],
): ExtractedAttendanceFacts {
  const storage = parseFacts(meeting.attendanceFacts)
  const review = parseReview(meeting.speakerReview)
  const directory = activeDirectory(users)
  const [actualStartMs, actualEndMs] = actualTimes(meeting, storage)
  const durationMs =
    actualStartMs != null && actualEndMs != null && actualEndMs > actualStartMs
      ? actualEndMs - actualStartMs
      : null

  const excludedFacts = storage.manualAttendees.filter((x) => x.status === 'excluded')
  const excludedUids = [...new Set(excludedFacts.map((x) => x.uid))]
  const excluded = new Set(excludedUids)
  const pendingFacts: PendingAttendanceFact[] = []
  const byUid = new Map<string, VerifiedAttendanceFact>()
  // Add sources in increasing order of precedence. Keep manual provenance on merged facts.
  const addVerified = (
    uid: string,
    source: AttendanceFactSource,
    detail: Partial<VerifiedAttendanceFact> = {},
  ) => {
    if (excluded.has(uid) || !isInternalUid(uid, directory)) return
    const previous = byUid.get(uid)
    byUid.set(uid, {
      ...previous,
      ...detail,
      uid,
      status: 'verified',
      source,
      sources: [...new Set([...(previous?.sources ?? []), source])],
    })
  }

  const rawIntervals = new Map<string, Array<[number, number]>>()
  const guestSids = new Set<string>()
  let incompleteSessions = 0
  for (const row of sessionRows) {
    const subject = String(row.subject_id || '')
    if (!subject || subject.startsWith('rec-')) continue
    if (subject.startsWith('guest-')) {
      if (row.sid) guestSids.add(row.sid)
      else guestSids.add(subject)
    }
    const joined = sessionMs(row.joined_ms)
    const exited = sessionMs(row.left_ms)
    const left = exited ?? sessionMs(row.last_seen_ms)
    if ((!joined || !exited || exited <= joined) && !subject.startsWith('guest-')) incompleteSessions++
    if (!joined || !left || left <= joined) continue
    const from = actualStartMs != null ? Math.max(joined, actualStartMs) : joined
    const until = actualEndMs != null ? Math.min(left, actualEndMs) : left
    if (until <= from) continue
    if (!rawIntervals.has(subject)) rawIntervals.set(subject, [])
    rawIntervals.get(subject)!.push([from, until])
  }

  const sharedDeviceSubjects = new Set(storage.sharedDeviceSubjectIds)
  const sharedTracks = new Set(review?.sharedTrackIds)
  const trackOwners = new Map<string, string>()
  const [onlyOnlineSubject] = rawIntervals.size === 1 ? rawIntervals.keys() : []
  for (const trackId of sharedTracks) {
    const track = meeting.media?.find((item) => item.id === trackId || item.trackId === trackId)
    const subject = track?.uid || track?.userId || track?.subjectId || onlyOnlineSubject
    if (subject) {
      sharedDeviceSubjects.add(subject)
      trackOwners.set(trackId, subject)
    }
  }

  const intervalsByUid: ExtractedAttendanceFacts['intervalsByUid'] = []
  for (const [subject, intervals] of rawIntervals) {
    if (subject.startsWith('guest-')) continue
    const merged = mergeIntervals(intervals)
    const ms = intervalMs(merged)
    intervalsByUid.push({ uid: subject, intervals: merged, ms })
    if (sharedDeviceSubjects.has(subject) || excluded.has(subject)) continue
    if (!isInternalUid(subject, directory)) {
      pendingFacts.push({
        kind: 'unverified_role',
        status: 'pending_verification',
        subjectId: subject,
        reason: '连接账号不在有效内部目录中，需核实身份',
      })
      continue
    }
    addVerified(subject, 'attendance_sessions', { onlineMs: ms })
  }

  const reviewedRoles = new Set<string>()
  const reviewedTracks = new Set<string>()
  const adjudicated = new Set(excluded)
  for (const entry of storage.manualAttendees) {
    if (entry.status === 'verified' && isInternalUid(entry.uid, directory)) adjudicated.add(entry.uid)
  }
  for (const role of review?.roles ?? []) {
    if (role.status !== 'verified' || !role.mappedUid || !isInternalUid(role.mappedUid, directory)) continue
    addVerified(role.mappedUid, 'speaker_review', {
      roleId: role.roleId,
      ...(role.verifiedBy ? { by: role.verifiedBy } : {}),
      ...(role.verifiedAt != null ? { at: role.verifiedAt } : {}),
    })
    adjudicated.add(role.mappedUid)
    reviewedRoles.add(role.roleId)
    if (role.trackId) reviewedTracks.add(role.trackId)
  }
  for (const segment of Object.values(review?.segments ?? {})) {
    if (segment.status !== 'verified' || !segment.mappedUid || !isInternalUid(segment.mappedUid, directory))
      continue
    addVerified(segment.mappedUid, 'speaker_review', segment.roleId ? { roleId: segment.roleId } : {})
    adjudicated.add(segment.mappedUid)
  }

  for (const entry of storage.manualAttendees) {
    if (entry.status === 'verified')
      addVerified(entry.uid, 'manual', { by: entry.by, at: entry.at, reason: entry.reason })
  }

  const unresolvedDevices = new Set(storage.sharedDeviceSubjectIds)
  for (const [trackId, subject] of trackOwners) {
    if (!reviewedTracks.has(trackId)) unresolvedDevices.add(subject)
  }
  for (const subjectId of unresolvedDevices) {
    if (adjudicated.has(subjectId)) continue
    pendingFacts.push({
      kind: 'shared_device',
      status: 'pending_verification',
      subjectId,
      reason: rawIntervals.has(subjectId)
        ? '共用设备连接，需独立核实参会者身份'
        : '共用设备缺少对应连接证据，需核实参会者身份',
    })
  }
  for (const trackId of sharedTracks) {
    if (trackOwners.has(trackId) || reviewedTracks.has(trackId)) continue
    pendingFacts.push({
      kind: 'shared_device',
      status: 'pending_verification',
      trackId,
      reason: '共用音轨尚未关联到设备连接，需核实参会者身份',
    })
  }
  for (const role of review?.roles ?? []) {
    if (reviewedRoles.has(role.roleId)) continue
    const { mappedUid, candidateUids, trackId } = role
    if (mappedUid && adjudicated.has(mappedUid) && role.status !== 'conflict') continue
    if (candidateUids.length && candidateUids.every((uid) => excluded.has(uid))) continue
    if (
      role.status !== 'conflict' &&
      trackId &&
      sharedTracks.has(trackId) &&
      candidateUids.length === 1 &&
      adjudicated.has(candidateUids[0])
    )
      continue
    pendingFacts.push({
      kind: 'unverified_role',
      status: 'pending_verification',
      roleId: role.roleId,
      label: role.label || undefined,
      candidateUids,
      reason:
        role.status === 'conflict'
          ? '身份核实存在冲突，未计入已认证参会'
          : role.status === 'verified'
            ? '声源尚无有效内部成员映射，需核实身份'
            : '声源关联未核实，未计入已认证参会',
    })
  }

  const verifiedFacts = [...byUid.values()].sort((a, b) => a.uid.localeCompare(b.uid))

  return {
    actualStartMs,
    actualEndMs,
    durationMs,
    verifiedUids: verifiedFacts.map((f) => f.uid),
    verifiedFacts,
    excludedUids,
    excludedFacts,
    pendingFacts: pendingFacts.filter((fact) => !fact.subjectId || !adjudicated.has(fact.subjectId)),
    guestConnections: guestSids.size,
    incompleteSessions,
    intervalsByUid,
    storage,
  }
}

export function monthBounds(month: string): { monthStartMs: number; nextMonthStartMs: number } {
  assert(/^\d{4}-(0[1-9]|1[0-2])$/.test(month), '月份格式应为 YYYY-MM')
  const monthStart = new Date(`${month}-01T00:00:00Z`)
  const utcOffsetMs = 8 * 60 * 60 * 1000
  const monthStartMs = monthStart.getTime() - utcOffsetMs
  const nextMonthStartMs = monthStart.setUTCMonth(monthStart.getUTCMonth() + 1) - utcOffsetMs
  return { monthStartMs, nextMonthStartMs }
}

export async function computeImportDigest(text: string, audioPath?: string): Promise<string> {
  const digest = createHash('sha256')
  if (audioPath) {
    for await (const chunk of createReadStream(audioPath)) digest.update(chunk)
    return digest.digest('hex')
  }
  const normalizedText = text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n')
  return digest.update(normalizedText).digest('hex')
}

const TERMINAL_STATUSES = new Set(['published', 'review', 'failed'])
export const isAttendanceMeeting = (m: MeetingLike): boolean =>
  TERMINAL_STATUSES.has(m.status ?? '') && m.example !== true && !m.purged

export const canViewAttendance = (m: MeetingLike, uid: string): boolean =>
  isAttendanceMeeting(m) &&
  !m.blocked?.includes(uid) &&
  (m.host === uid || (m.status === 'published' && !!m.participants?.includes(uid)))

const importKey = (m: MeetingLike) => JSON.stringify([m.project_id, m.importDigest])

function buildMonthly(
  meetings: MeetingLike[],
  sessionsByMid: Map<string, SessionRow[]>,
  users: DirectoryUser[],
  query: MonthlyQuery,
): MonthlyDetailsResult {
  const { monthStartMs, nextMonthStartMs } = monthBounds(query.month)
  const eligible = meetings.filter(
    (m) => canViewAttendance(m, query.uid) && (!query.project || m.project_id === query.project),
  )

  const canonical = new Map<string, MeetingLike>()
  for (const m of eligible) {
    if (!m.importDigest) continue
    const key = importKey(m)
    const current = canonical.get(key)
    if (
      !current ||
      (m.created || 0) < (current.created || 0) ||
      ((m.created || 0) === (current.created || 0) && m.id < current.id)
    )
      canonical.set(key, m)
  }
  const rows: MonthlyRow[] = []
  for (const m of eligible) {
    if (query.mid && m.id !== query.mid) continue
    const parsed = extractMeetingAttendanceFacts(m, sessionsByMid.get(m.id) || [], users)
    const { actualStartMs, actualEndMs } = parsed
    // Missing actual start falls back to the scheduled start only for bucketing
    // pending rows (missing_duration); verified totals still require real times.
    const bucketStart = actualStartMs ?? numOrNull(m.start)
    const startsInMonth =
      bucketStart != null && bucketStart >= monthStartMs && bucketStart < nextMonthStartMs
    const carriedOver =
      !startsInMonth &&
      actualStartMs != null &&
      actualEndMs != null &&
      actualStartMs < monthStartMs &&
      actualEndMs > monthStartMs
    if (!startsInMonth && !carriedOver) continue

    const reasons: PendingReason[] = []
    const duplicate = !!(m.importDigest && canonical.get(importKey(m))?.id !== m.id)
    if (duplicate) reasons.push('duplicate_import')
    if (parsed.durationMs == null) reasons.push('missing_duration')
    if (parsed.verifiedUids.length === 0) reasons.push('missing_attendance')
    for (const fact of parsed.pendingFacts) {
      const kind = fact.kind === 'shared_device' ? 'shared_device' : 'unverified_role'
      if (!reasons.includes(kind)) reasons.push(kind)
    }
    const status: 'verified' | 'pending' = reasons.length ? 'pending' : 'verified'
    if (query.status && query.status !== 'all' && query.status !== status) continue
    const sliceDurationMs =
      actualStartMs != null && actualEndMs != null
        ? Math.max(0, Math.min(actualEndMs, nextMonthStartMs) - Math.max(actualStartMs, monthStartMs))
        : 0
    const verifiedAttendeeCount = parsed.verifiedUids.length
    const isVerified = status === 'verified'
    const participantVisits = isVerified && startsInMonth ? verifiedAttendeeCount : 0
    const personMs = isVerified ? sliceDurationMs * verifiedAttendeeCount : 0

    rows.push({
      mid: m.id,
      title: m.title || '未命名会议',
      project_id: m.project_id || '日常协作',
      status,
      startsInMonth,
      carriedOver,
      actualStartMs,
      actualEndMs,
      sliceDurationMs: isVerified ? sliceDurationMs : 0,
      verifiedAttendeeCount,
      participantVisits,
      personMs,
      reasons,
      verifiedFacts: parsed.verifiedFacts,
      excludedFacts: parsed.excludedFacts,
      pendingFacts: parsed.pendingFacts,
      guestConnections: parsed.guestConnections,
      incompleteSessions: parsed.incompleteSessions,
      ...(m.importDigest ? { importDigest: m.importDigest } : {}),
      link: '#/meeting/' + encodeURIComponent(m.id),
    })
  }
  rows.sort((a, b) => (b.actualStartMs || 0) - (a.actualStartMs || 0) || a.mid.localeCompare(b.mid))

  const verifiedRows = rows.filter((r) => r.status === 'verified')
  const pendingRows = rows.filter((r) => r.status === 'pending')
  const reasons: Record<PendingReason, number> = {
    missing_duration: 0,
    missing_attendance: 0,
    shared_device: 0,
    unverified_role: 0,
    duplicate_import: 0,
  }
  for (const row of pendingRows) for (const reason of row.reasons) reasons[reason]++

  return {
    policyVersion: STATS_POLICY_VERSION,
    timezone: ENTERPRISE_TIMEZONE,
    month: query.month,
    project: query.project || '',
    monthStartMs,
    nextMonthStartMs,
    verified: {
      meetingCount: verifiedRows.filter((r) => r.startsInMonth).length,
      durationMs: verifiedRows.reduce((sum, r) => sum + r.sliceDurationMs, 0),
      participantVisits: verifiedRows.reduce((sum, r) => sum + r.participantVisits, 0),
      personMs: verifiedRows.reduce((sum, r) => sum + r.personMs, 0),
      verifiedRowCount: verifiedRows.length,
      carriedCount: verifiedRows.filter((r) => r.carriedOver).length,
    },
    pending: {
      meetingCount: pendingRows.length,
      reasons,
    },
    status: query.status || 'all',
    rows,
  }
}

export function computeMonthlyStats(
  meetings: MeetingLike[],
  sessionsByMid: Map<string, SessionRow[]>,
  users: DirectoryUser[],
  query: MonthlyQuery,
): MonthlyStatsResult {
  const { rows: _rows, ...stats } = buildMonthly(meetings, sessionsByMid, users, query)
  return stats
}

export function queryMonthlyDetails(
  meetings: MeetingLike[],
  sessionsByMid: Map<string, SessionRow[]>,
  users: DirectoryUser[],
  query: MonthlyQuery,
): MonthlyDetailsResult {
  return buildMonthly(meetings, sessionsByMid, users, query)
}
