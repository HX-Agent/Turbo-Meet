import { z } from 'zod'
import { check, id, now } from './db.js'

const uid = z.string().trim().min(1).max(64)
const label = z.string().trim().min(1).max(120)
const confidence = z.enum(['high', 'medium', 'low', 'unknown'])
const status = z.enum(['unverified', 'verified', 'unknown', 'conflict'])
const historyScope = z.enum(['track', 'role', 'segment', 'batch'])

/** Meeting-local, ephemeral draft fields; never written back to meeting.rows or item.owner. */
export const speakerRoleSchema = z.object({
  roleId: z.string().regex(/^role-[A-Z0-9_-]{1,32}$/),
  label,
  trackId: uid.optional(),
  candidateUids: z.array(uid).max(200),
  mappedUid: uid.nullable(),
  confidence,
  status,
  verifiedBy: uid.optional(),
  verifiedAt: z.number().int().optional(),
  note: z.string().max(600).optional(),
})

export const speakerSegmentSchema = z.object({
  segmentId: uid,
  originalSpeaker: z.string(),
  roleId: z.string().nullable(),
  mappedUid: uid.nullable(),
  confidence,
  status,
  verifiedBy: uid.optional(),
  verifiedAt: z.number().int().optional(),
})

export const speakerReviewHistorySchema = z.object({
  id: uid,
  at: z.number().int(),
  by: uid,
  scope: historyScope,
  targetId: z.string(),
  before: z.record(z.string(), z.unknown()),
  after: z.record(z.string(), z.unknown()),
  reason: z.string().max(600).optional(),
})

/** Locked F-403 persistence contract stored at meeting.speakerReview (meetings.body JSONB). */
export const speakerReviewSchema = z.object({
  version: z.literal(1),
  sharedTrackIds: z.array(uid).max(200),
  roles: z.array(speakerRoleSchema).max(100),
  segments: z.record(uid, speakerSegmentSchema),
  history: z.array(speakerReviewHistorySchema),
})

export type SpeakerConfidence = z.infer<typeof confidence>
export type SpeakerStatus = z.infer<typeof status>
export type SpeakerRole = z.infer<typeof speakerRoleSchema>
export type SpeakerSegment = z.infer<typeof speakerSegmentSchema>
export type SpeakerReviewHistory = z.infer<typeof speakerReviewHistorySchema>
export type LockedSpeakerReview = z.infer<typeof speakerReviewSchema>

/** Review draft patch. `rev` must equal meeting.rev on apply (409 otherwise). */
export const speakerReviewPatchSchema = z.object({
  rev: z.number().int().optional(),
  sharedTrackIds: z.array(uid).max(200).optional(),
  roles: z
    .array(
      z.object({
        roleId: speakerRoleSchema.shape.roleId,
        label: label.optional(),
        trackId: uid.nullable().optional(),
        candidateUids: z.array(uid).max(200).optional(),
        mappedUid: uid.nullable().optional(),
        confidence: confidence.optional(),
        status: status.optional(),
        note: z.string().max(600).optional(),
      }),
    )
    .max(100)
    .optional(),
  segments: z
    .record(
      uid,
      z.object({
        roleId: z.string().nullable().optional(),
        mappedUid: uid.nullable().optional(),
        confidence: confidence.optional(),
        status: status.optional(),
      }),
    )
    .optional(),
  batchConfirm: z
    .object({
      targetIds: z.array(uid).min(1).max(500),
      mappedUid: uid.nullable(),
      status: z.enum(['verified', 'unknown', 'conflict']).optional(),
      confidence: confidence.optional(),
      reason: z.string().max(600).optional(),
    })
    .optional(),
})

export type SpeakerReviewPatch = z.infer<typeof speakerReviewPatchSchema>

export type SpeakerReviewAffectedItem = { id: string; kind: string; title: string }
export type SpeakerReviewPreview = {
  affectedSegmentIds: string[]
  affectedSegmentCount: number
  affectedItems: SpeakerReviewAffectedItem[]
  attendance: {
    before: number
    after: number
    delta: number
    verifiedUidsBefore: string[]
    verifiedUidsAfter: string[]
    addedUids: string[]
    removedUids: string[]
  }
}

export type SpeakerAttendanceSummary = {
  verifiedUids: string[]
  sharedTrackIds: string[]
  unverifiedRoleCount: number
  conflictSegmentCount: number
}

export type SpeakerViewSegment = {
  segmentId: string
  originalSpeaker: string
  resolvedSpeaker: string
  verificationStatus: SpeakerStatus
  roleId: string | null
  roleLabel: string | null
  mappedUid: string | null
  confidence: SpeakerConfidence
  verifiedBy: string | null
  verifiedAt: number | null
  attributionSource: 'original' | 'review'
}

export type SpeakerView = {
  version: 1
  sharedTrackIds: string[]
  roles: SpeakerRole[]
  segments: SpeakerViewSegment[]
}

export type DirectoryUser = {
  id: string
  name?: string
  aliases?: string[]
  disabled?: boolean
}

export type MeetingSource = {
  id?: string
  rev?: number
  rows?: Array<{
    id: string
    at?: number | null
    text?: string
    speaker?: string
    track?: string
    author?: string
  }>
  media?: Array<{ id: string; speaker?: string; offset?: number; uid?: string }>
  items?: Array<{ id: string; kind?: string; title?: string; refs?: string[] }>
  speakerReview?: LockedSpeakerReview | null
}

type UserSource = DirectoryUser[] | (() => DirectoryUser[] | Promise<DirectoryUser[]>)

// Generically named diarization / shared-microphone speaker tags, scoped to this meeting only.
const genericTag = /^(?:说话人|发言人|角色|Speaker|SPK)[\s_-]*([A-Za-z0-9一二三四五六七八九十]+)$/i
const chineseDigits = '一二三四五六七八九'
const letterIndex = (token: string): string | null => {
  const upper = token.toUpperCase()
  if (/^[A-Z]$/.test(upper)) return upper
  if (upper === '0') return '0'
  const digit = /^\d+$/.test(upper)
    ? Number(upper)
    : upper === '十'
      ? 10
      : upper.length === 1
        ? chineseDigits.indexOf(upper) + 1
        : 0
  return digit >= 1 && digit <= 26 ? String.fromCharCode(64 + digit) : null
}
export const genericRoleKey = (speaker: string | undefined | null): string | null => {
  const match = (speaker || '').trim().match(genericTag)
  return match ? letterIndex(match[1].replace(/^0+/, '') || '0') : null
}

const clone = <T>(value: T): T => structuredClone(value)
const privacyName = (value: string) => value.trim().replace(/\s+/g, ' ')
const isUid = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const explicitOverride = '单片段覆盖'
const inheritRole = '按角色重新绑定'

function stateFor(
  mappedUid: string | null | undefined,
  nextStatus?: SpeakerStatus,
  nextConfidence?: SpeakerConfidence,
): { mappedUid: string | null; status: SpeakerStatus; confidence: SpeakerConfidence } {
  const uidValue = mappedUid ?? null
  const result = nextStatus ?? (uidValue ? 'verified' : 'unknown')
  check(!(result === 'verified' && !uidValue), '已核实归属必须指定有效目录成员，或显式标记为未知')
  check(!(result === 'unverified' && uidValue), '待核实归属不能指定成员')
  check(!((result === 'unknown' || result === 'conflict') && uidValue), '未知或冲突归属不能指定成员')
  const conf = nextConfidence ?? (result === 'verified' ? 'high' : result === 'unknown' ? 'unknown' : 'low')
  return { mappedUid: uidValue, status: result, confidence: conf }
}

function stampVerification(
  target: { status: SpeakerStatus; verifiedBy?: string; verifiedAt?: number },
  actor: string,
  at: number,
) {
  if (target.status === 'unverified') {
    delete target.verifiedBy
    delete target.verifiedAt
  } else {
    target.verifiedBy = actor
    target.verifiedAt = at
  }
}

/**
 * Build a fresh, meeting-local speaker review from meeting.rows and meeting.media.
 * Never reads previous meetings and never mutates raw transcript rows.
 */
export function initSpeakerReview(meeting: MeetingSource): LockedSpeakerReview {
  const rows = meeting.rows || []
  const media = meeting.media || []
  const mediaIds = new Set(media.map((t) => t.id))
  const observed = new Map<string, Set<string>>()
  const roleOfRow = new Map<string, string>()
  for (const row of rows) {
    const key = genericRoleKey(row.speaker)
    if (!key) continue
    const roleId = 'role-' + key
    roleOfRow.set(row.id, roleId)
    const tracks = observed.get(roleId) || new Set<string>()
    if (row.track && mediaIds.has(row.track)) tracks.add(row.track)
    observed.set(roleId, tracks)
  }

  // Guarantee at least role-A/B/C so the review UI always exposes three meeting-local roles.
  const keys = new Set<string>(['A', 'B', 'C'])
  for (const roleId of observed.keys()) keys.add(roleId.slice(5))
  const trackLabels = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!row.track || !mediaIds.has(row.track)) continue
    const key = genericRoleKey(row.speaker)
    if (!key) continue
    const set = trackLabels.get(row.track) || new Set<string>()
    set.add(key)
    trackLabels.set(row.track, set)
  }
  const globalKeys = new Set(roleOfRow.values())
  const sharedTrackIds = media
    .filter((t) => {
      const onTrack = trackLabels.get(t.id)
      if (onTrack) return onTrack.size >= 2
      // Imported single-track audio often carries no row.track; multiple generic tags imply a shared mic.
      return !rows.some((r) => r.track && mediaIds.has(r.track)) && globalKeys.size >= 2 && media.length === 1
    })
    .map((t) => t.id)

  const roles: SpeakerRole[] = [...keys].sort().map((key) => {
    const roleId = 'role-' + key
    const tracks = observed.get(roleId)
    return {
      roleId,
      label: '本场角色 ' + key,
      ...(tracks?.size === 1 ? { trackId: [...tracks][0] } : {}),
      candidateUids: [],
      mappedUid: null,
      confidence: tracks ? 'low' : 'unknown',
      status: 'unverified',
    }
  })

  const segments: Record<string, SpeakerSegment> = Object.create(null)
  for (const row of rows) {
    const roleId = roleOfRow.get(row.id) ?? null
    const role = roles.find((r) => r.roleId === roleId)
    segments[row.id] = {
      segmentId: row.id,
      originalSpeaker: row.speaker || '',
      roleId,
      mappedUid: null,
      confidence: role ? 'low' : 'unknown',
      status: 'unverified',
    }
  }
  return { version: 1, sharedTrackIds, roles, segments, history: [] }
}

/** Keep saved review decisions while incorporating any newly transcribed rows. */
export function currentSpeakerReview(meeting: MeetingSource): LockedSpeakerReview {
  const saved = meeting.speakerReview
  if (!saved) return initSpeakerReview(meeting)
  const rows = meeting.rows || []
  if (
    rows.length === Object.keys(saved.segments).length &&
    rows.every((row) => Object.hasOwn(saved.segments, row.id))
  )
    return saved
  const fresh = initSpeakerReview(meeting)
  return {
    ...saved,
    roles: [
      ...saved.roles,
      ...fresh.roles.filter((role) => !saved.roles.some((r) => r.roleId === role.roleId)),
    ],
    segments: Object.fromEntries(
      rows.map(({ id }) => [id, Object.hasOwn(saved.segments, id) ? saved.segments[id] : fresh.segments[id]]),
    ),
  }
}

const resolveUsers = async (users?: UserSource): Promise<DirectoryUser[] | null> => {
  if (users === undefined) return null
  return typeof users === 'function' ? await users() : users
}

function historyEntry(
  at: number,
  by: string,
  scope: SpeakerReviewHistory['scope'],
  targetId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  reason?: string,
): SpeakerReviewHistory {
  return {
    id: id(),
    at,
    by,
    scope,
    targetId,
    before,
    after,
    ...(reason ? { reason } : {}),
  }
}

/** Apply a validated patch to a cloned review and record the changes. */
function changeReview(
  meeting: MeetingSource,
  base: LockedSpeakerReview,
  patch: SpeakerReviewPatch,
  actor: string,
  roster: DirectoryUser[] | null,
): LockedSpeakerReview {
  const review = clone(base)
  const history: SpeakerReviewHistory[] = []
  const at = now()
  const mediaIds = new Set((meeting.media || []).map((t) => t.id))
  const rowIds = new Set((meeting.rows || []).map((r) => r.id))
  const directory = new Map((roster || []).map((u) => [u.id, u]))
  const overrides = new Set<string>()
  for (const event of review.history) {
    if (event.scope === 'segment' && event.reason === explicitOverride) overrides.add(event.targetId)
    if (event.scope === 'segment' && event.reason === inheritRole) overrides.delete(event.targetId)
    if (event.scope === 'batch' && Array.isArray(event.after.explicitSegmentIds))
      for (const sid of event.after.explicitSegmentIds) if (isUid(sid)) overrides.add(sid)
  }

  const validMember = (value: string): string => {
    check(roster !== null, '缺少目录信息，无法校验归属成员')
    const u = directory.get(value)
    check(u && !u.disabled, '归属成员不存在或已停用，请从目录选择', 400)
    return value
  }
  const validUid = (value: string | null | undefined) => (value ? validMember(value) : null)
  const editState = (
    current: { mappedUid: string | null; status: SpeakerStatus },
    patch: { mappedUid?: string | null; status?: SpeakerStatus },
  ) => {
    const status = patch.status ?? (patch.mappedUid === undefined ? current.status : undefined)
    const mapping = patch.status && patch.status !== 'verified' ? null : current.mappedUid
    return { mappedUid: validUid(patch.mappedUid === undefined ? mapping : patch.mappedUid), status }
  }
  const validRoleId = (value: string | null | undefined): string | null => {
    if (!isUid(value)) return null
    check(
      review.roles.some((r) => r.roleId === value),
      '本场角色不存在',
      400,
    )
    return value
  }

  const setRoleState = (
    role: SpeakerRole,
    mappedUid: string | null | undefined,
    nextStatus?: SpeakerStatus,
    nextConfidence?: SpeakerConfidence,
  ) => {
    const next = stateFor(mappedUid, nextStatus, nextConfidence)
    const prev = { ...role }
    role.mappedUid = next.mappedUid
    role.status = next.status
    role.confidence = next.confidence
    stampVerification(role, actor, at)
    const before: Record<string, SpeakerSegment> = Object.create(null)
    const after: Record<string, SpeakerSegment> = Object.create(null)
    for (const seg of Object.values(review.segments)) {
      if (seg.roleId !== role.roleId) continue
      const overridden =
        overrides.has(seg.segmentId) ||
        seg.status === 'conflict' ||
        seg.mappedUid !== prev.mappedUid ||
        seg.status !== prev.status ||
        seg.confidence !== prev.confidence ||
        seg.verifiedAt !== prev.verifiedAt ||
        seg.verifiedBy !== prev.verifiedBy
      if (overridden) continue
      before[seg.segmentId] = { ...seg }
      seg.mappedUid = role.mappedUid
      seg.status = role.status
      seg.confidence = role.confidence
      stampVerification(seg, actor, at)
      after[seg.segmentId] = { ...seg }
    }
    return { before, after }
  }
  const setSegmentState = (
    seg: SpeakerSegment,
    mappedUid: string | null | undefined,
    nextStatus?: SpeakerStatus,
    nextConfidence?: SpeakerConfidence,
  ) => {
    const next = stateFor(mappedUid, nextStatus, nextConfidence)
    seg.mappedUid = next.mappedUid
    seg.status = next.status
    seg.confidence = next.confidence
    stampVerification(seg, actor, at)
  }

  if (patch.sharedTrackIds !== undefined) {
    const unique = [...new Set(patch.sharedTrackIds)]
    check(
      unique.every((tid) => mediaIds.has(tid)),
      '共用麦克风音轨不属于本场会议',
      400,
    )
    if (
      unique.length !== review.sharedTrackIds.length ||
      unique.some((tid, i) => tid !== review.sharedTrackIds[i])
    ) {
      const before = { sharedTrackIds: [...review.sharedTrackIds] }
      review.sharedTrackIds = unique
      history.push(historyEntry(at, actor, 'track', 'sharedTrackIds', before, { sharedTrackIds: unique }))
    }
  }

  if (patch.roles?.length) {
    check(new Set(patch.roles.map((r) => r.roleId)).size === patch.roles.length, '重复的角色编号')
    for (const item of patch.roles) {
      let role = review.roles.find((r) => r.roleId === item.roleId)
      const before = role ? { ...role } : {}
      if (!role) {
        role = {
          roleId: item.roleId,
          label: item.label || '本场角色 ' + item.roleId.slice(5),
          candidateUids: [],
          mappedUid: null,
          confidence: 'unknown',
          status: 'unverified',
        }
        review.roles.push(role)
      }
      if (item.label !== undefined) role.label = privacyName(item.label)
      if (item.trackId !== undefined) {
        check(item.trackId === null || mediaIds.has(item.trackId), '角色关联音轨不属于本场会议', 400)
        if (item.trackId === null) delete role.trackId
        else role.trackId = item.trackId
      }
      if (item.candidateUids !== undefined)
        role.candidateUids = [...new Set(item.candidateUids.map(validMember))]
      if (item.note !== undefined) {
        if (item.note) role.note = item.note
        else delete role.note
      }
      const explicit =
        item.mappedUid !== undefined || item.status !== undefined || item.confidence !== undefined
      let affected
      if (explicit) {
        const next = editState(role, item)
        affected = setRoleState(role, next.mappedUid, next.status, item.confidence)
      }
      if (JSON.stringify(before) !== JSON.stringify(role))
        history.push(
          historyEntry(
            at,
            actor,
            'role',
            role.roleId,
            { ...before, ...(affected && { segments: affected.before }) },
            { ...role, ...(affected && { segments: affected.after }) },
          ),
        )
    }
    review.roles.sort((a, b) => a.roleId.localeCompare(b.roleId))
  }

  if (patch.segments && Object.keys(patch.segments).length) {
    for (const [segmentId, item] of Object.entries(patch.segments)) {
      check(rowIds.has(segmentId), '片段编号不存在于本场原文', 400)
      const seg = review.segments[segmentId]
      const before = { ...seg }
      const explicit =
        item.mappedUid !== undefined || item.status !== undefined || item.confidence !== undefined
      if (item.roleId !== undefined) {
        const roleId = validRoleId(item.roleId)
        seg.roleId = roleId
        if (!explicit) {
          overrides.delete(segmentId)
          const role = review.roles.find((r) => r.roleId === roleId)
          seg.mappedUid = validUid(role?.mappedUid)
          seg.status = role?.status || 'unverified'
          seg.confidence = role?.confidence || 'unknown'
          delete seg.verifiedBy
          delete seg.verifiedAt
          if (role?.verifiedBy) seg.verifiedBy = role.verifiedBy
          if (role?.verifiedAt !== undefined) seg.verifiedAt = role.verifiedAt
        }
      }
      if (explicit) {
        overrides.add(segmentId)
        const next = editState(seg, item)
        setSegmentState(seg, next.mappedUid, next.status, item.confidence)
      }
      if (explicit || item.roleId !== undefined)
        history.push(
          historyEntry(
            at,
            actor,
            'segment',
            segmentId,
            before,
            { ...seg },
            explicit ? explicitOverride : inheritRole,
          ),
        )
    }
  }

  if (patch.batchConfirm) {
    const {
      targetIds,
      mappedUid,
      status: nextStatus,
      confidence: nextConfidence,
      reason,
    } = patch.batchConfirm
    const uidValue = validUid(mappedUid)
    const targets = [...new Set(targetIds)]
    const before = {
      roles: Object.create(null) as Record<string, SpeakerRole>,
      segments: Object.create(null) as Record<string, SpeakerSegment>,
    }
    const after = {
      roles: Object.create(null) as Record<string, SpeakerRole>,
      segments: Object.create(null) as Record<string, SpeakerSegment>,
      explicitSegmentIds: [] as string[],
    }
    for (const targetId of targets) {
      const role = review.roles.find((r) => r.roleId === targetId)
      if (role) {
        before.roles[targetId] = { ...role }
        const affected = setRoleState(role, uidValue, nextStatus, nextConfidence)
        after.roles[targetId] = { ...role }
        for (const sid of Object.keys(affected.before)) {
          before.segments[sid] ??= affected.before[sid]
          after.segments[sid] = affected.after[sid]
        }
        continue
      }
      const seg = review.segments[targetId]
      check(Object.hasOwn(review.segments, targetId), '批量确认目标不存在于本场角色或原文', 400)
      overrides.add(targetId)
      after.explicitSegmentIds.push(targetId)
      before.segments[targetId] ??= { ...seg }
      setSegmentState(seg, uidValue, nextStatus, nextConfidence)
      after.segments[targetId] = { ...seg }
    }
    history.push(historyEntry(at, actor, 'batch', targets.join(','), before, after, reason))
  }

  review.history.push(...history)
  return speakerReviewSchema.parse(review)
}

/** Validate `rev` and apply the patch atomically to meeting.speakerReview; never touches meeting.rows or items. */
export async function applySpeakerReview(
  meeting: MeetingSource,
  patch: unknown,
  actor: string,
  users?: UserSource,
): Promise<LockedSpeakerReview> {
  const data = speakerReviewPatchSchema.parse(patch)
  check(data.rev === meeting.rev, '内容已被更新，请刷新后再操作', 409)
  const roster = await resolveUsers(users)
  const base = currentSpeakerReview(meeting)
  const review = changeReview(meeting, base, data, actor, roster)
  meeting.speakerReview = review
  return review
}

/** Non-mutating impact analysis for a pending patch, including referenced draft items. */
export async function previewSpeakerReview(
  meeting: MeetingSource,
  patch: unknown,
  users?: UserSource,
): Promise<SpeakerReviewPreview> {
  const data = speakerReviewPatchSchema.parse(patch)
  check(data.rev === meeting.rev, '内容已被更新，请刷新后再操作', 409)
  const roster = await resolveUsers(users)
  const base = currentSpeakerReview(meeting)
  const review = changeReview(meeting, base, data, 'preview', roster)
  const affectedSegmentIds = Object.keys(review.segments).filter(
    (sid) => JSON.stringify(base.segments[sid] || null) !== JSON.stringify(review.segments[sid]),
  )
  const affected = new Set(affectedSegmentIds)
  const affectedItems: SpeakerReviewAffectedItem[] = (meeting.items || [])
    .filter((i) => (i.refs || []).some((ref) => affected.has(ref)))
    .map((i) => ({ id: i.id, kind: i.kind || '', title: i.title || '' }))
  const before = summarizeSpeakerAttendance({ ...meeting, speakerReview: base })
  const after = summarizeSpeakerAttendance({ ...meeting, speakerReview: review })
  const beforeSet = new Set(before.verifiedUids)
  const afterSet = new Set(after.verifiedUids)
  return {
    affectedSegmentIds,
    affectedSegmentCount: affectedSegmentIds.length,
    affectedItems,
    attendance: {
      before: before.verifiedUids.length,
      after: after.verifiedUids.length,
      delta: after.verifiedUids.length - before.verifiedUids.length,
      verifiedUidsBefore: before.verifiedUids,
      verifiedUidsAfter: after.verifiedUids,
      addedUids: [...afterSet].filter((u) => !beforeSet.has(u)),
      removedUids: [...beforeSet].filter((u) => !afterSet.has(u)),
    },
  }
}

/** Derive display attribution without modifying meeting.rows. */
export function presentSpeakerView(
  meeting: MeetingSource,
  users: DirectoryUser[] = [],
  { publicOnly = false }: { publicOnly?: boolean } = {},
): SpeakerView {
  const review = currentSpeakerReview(meeting)
  const names = new Map(users.map((u) => [u.id, u.name || u.id]))
  const roles = new Map(review.roles.map((r) => [r.roleId, r]))
  const segments: SpeakerViewSegment[] = (meeting.rows || []).map((row) => {
    const seg = review.segments[row.id]
    const role = seg?.roleId ? roles.get(seg.roleId) : undefined
    const verificationStatus = seg?.status || 'unverified'
    const mappedUid = verificationStatus === 'verified' ? (seg?.mappedUid ?? null) : null
    return {
      segmentId: row.id,
      originalSpeaker: seg?.originalSpeaker ?? row.speaker ?? '',
      resolvedSpeaker: mappedUid ? names.get(mappedUid) || mappedUid : '',
      verificationStatus,
      roleId: publicOnly ? null : (seg?.roleId ?? null),
      roleLabel: publicOnly ? null : (role?.label ?? null),
      mappedUid,
      confidence: publicOnly ? 'unknown' : seg?.confidence || 'unknown',
      verifiedBy: publicOnly ? null : (seg?.verifiedBy ?? null),
      verifiedAt: publicOnly ? null : (seg?.verifiedAt ?? null),
      attributionSource: mappedUid ? 'review' : 'original',
    }
  })
  return {
    version: 1,
    sharedTrackIds: publicOnly ? [] : [...review.sharedTrackIds],
    roles: publicOnly ? [] : clone(review.roles),
    segments,
  }
}

export function summarizeSpeakerAttendance(meeting: MeetingSource): SpeakerAttendanceSummary {
  const review = currentSpeakerReview(meeting)
  const mediaIds = new Set((meeting.media || []).map((t) => t.id))
  const verified = new Set<string>()
  for (const seg of Object.values(review.segments))
    if (seg.status === 'verified' && seg.mappedUid) verified.add(seg.mappedUid)
  return {
    verifiedUids: [...verified],
    sharedTrackIds: review.sharedTrackIds.filter((tid) => mediaIds.has(tid)),
    unverifiedRoleCount: review.roles.filter((r) => r.status !== 'verified').length,
    conflictSegmentCount: Object.values(review.segments).filter((s) => s.status === 'conflict').length,
  }
}

export function speakerEvidence(meeting: Pick<MeetingSource, 'rows' | 'media' | 'speakerReview'>) {
  const review = currentSpeakerReview(meeting)
  const rows = new Map((meeting.rows || []).map((row) => [row.id, row]))
  const shared = new Set(review.sharedTrackIds)
  const roles = new Map(review.roles.map((role) => [role.roleId, role]))
  const trackFor = (id: string) => {
    const roleId = review.segments[id]?.roleId
    return rows.get(id)?.track || (roleId ? roles.get(roleId)?.trackId : undefined)
  }
  return {
    status: (id: string) => review.segments[id]?.status ?? 'unverified',
    needsNamedOwner: (id: string) =>
      shared.size > 0 ||
      (review.segments[id]?.status !== 'verified' &&
        (!!meeting.speakerReview || !!rows.get(id)?.track || !!review.segments[id]?.roleId)),
    unresolvedShared: (id: string) => {
      if (review.segments[id]?.status === 'verified' || !shared.size) return false
      const track = trackFor(id)
      return !track || shared.has(track)
    },
    deviceTracks: (id: string) => {
      const track = trackFor(id)
      return (meeting.media || []).filter((media) => (track ? media.id === track : shared.has(media.id)))
    },
  }
}
