import { z } from 'zod'

export const MIN_AUTO_CANCEL_WAIT_MS = 10 * 60 * 1000
export const EMPTY_END_GRACE_MS = 3 * 60 * 1000
export const SOLO_IDLE_PROMPT_MS = 15 * 60 * 1000
export const SOLO_IDLE_COUNTDOWN_SEC = 60

export type AttendanceSessionLike = {
  subject_id?: string | null
  joined_ms?: number | string | null
  last_seen_ms?: number | string | null
  left_ms?: number | string | null
}

export type LifecycleMeetingLike = {
  id: string
  status: string
  started?: number | null
  rows?: unknown[] | null
  media?: unknown[] | null
}

export type LifecycleDecision =
  | { action: 'wait'; reason: 'not_live' | 'not_empty' | 'within_initial_window' | 'grace_period' }
  | { action: 'end'; reason: 'empty_after_meeting' | 'solo_idle_timeout'; endedAt: number }
  | { action: 'cancel'; reason: 'empty_unattended' | 'solo_idle_unattended' }

export const autoCloseSchema = z
  .object({
    lastActiveMs: z.number().int().positive().optional(),
  })
  .strict()

function num(v: number | string | null | undefined): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

function realSubject(id: string | null | undefined): boolean {
  return !!id && !id.startsWith('rec-')
}

export function distinctParticipantCount(attendanceRows: AttendanceSessionLike[] = []): number {
  const seen = new Set<string>()
  for (const r of attendanceRows) {
    if (realSubject(r.subject_id)) seen.add(String(r.subject_id))
  }
  return seen.size
}

/**
 * A meeting is substantive if at least two distinct human participants ever joined,
 * or if any transcript/note rows or audio tracks were captured.
 */
export function hasSubstantiveMeeting(
  meeting: LifecycleMeetingLike,
  attendanceRows: AttendanceSessionLike[] = [],
): boolean {
  if ((meeting.rows?.length || 0) > 0) return true
  if ((meeting.media?.length || 0) > 0) return true
  return distinctParticipantCount(attendanceRows) >= 2
}

/**
 * Determine the most accurate actual end timestamp when a room empties or times out,
 * avoiding charging trailing empty-room wait time to meeting duration.
 */
export function lastParticipantDepartureMs(
  meeting: LifecycleMeetingLike,
  attendanceRows: AttendanceSessionLike[] = [],
  fallbackMs: number,
): number {
  const started = num(meeting.started) || 0
  let latest = 0
  for (const r of attendanceRows) {
    if (!realSubject(r.subject_id)) continue
    const left = num(r.left_ms)
    const seen = num(r.last_seen_ms)
    const joined = num(r.joined_ms)
    const candidate = left ?? seen ?? joined ?? 0
    if (candidate > latest) latest = candidate
  }
  const chosen = latest > 0 ? Math.min(latest, fallbackMs) : fallbackMs
  return Math.max(started, chosen)
}

export function evaluateEmptyMeeting(input: {
  meeting: LifecycleMeetingLike
  attendanceRows?: AttendanceSessionLike[]
  emptySinceMs: number | null | undefined
  nowMs: number
  minAutoCancelWaitMs?: number
  emptyGraceMs?: number
}): LifecycleDecision {
  const {
    meeting,
    attendanceRows = [],
    emptySinceMs,
    nowMs,
    minAutoCancelWaitMs = MIN_AUTO_CANCEL_WAIT_MS,
    emptyGraceMs = EMPTY_END_GRACE_MS,
  } = input

  if (meeting.status !== 'live') return { action: 'wait', reason: 'not_live' }
  if (emptySinceMs == null) return { action: 'wait', reason: 'not_empty' }

  const emptyFor = nowMs - emptySinceMs
  const substantive = hasSubstantiveMeeting(meeting, attendanceRows)

  if (substantive) {
    if (emptyFor < emptyGraceMs) return { action: 'wait', reason: 'grace_period' }
    const endedAt = lastParticipantDepartureMs(meeting, attendanceRows, emptySinceMs)
    return { action: 'end', reason: 'empty_after_meeting', endedAt }
  }

  const started = num(meeting.started) ?? emptySinceMs
  if (nowMs - started < minAutoCancelWaitMs) {
    return { action: 'wait', reason: 'within_initial_window' }
  }
  if (emptyFor < emptyGraceMs) {
    return { action: 'wait', reason: 'grace_period' }
  }
  return { action: 'cancel', reason: 'empty_unattended' }
}

export function evaluateSoloAutoClose(input: {
  meeting: LifecycleMeetingLike
  attendanceRows?: AttendanceSessionLike[]
  nowMs: number
  lastActiveMs?: number
}): Extract<LifecycleDecision, { action: 'end' | 'cancel' }> {
  const { meeting, attendanceRows = [], nowMs, lastActiveMs } = input
  if (!hasSubstantiveMeeting(meeting, attendanceRows)) {
    return { action: 'cancel', reason: 'solo_idle_unattended' }
  }
  const started = num(meeting.started) || 0
  const fallback =
    lastActiveMs && lastActiveMs > 0 ? Math.min(lastActiveMs, nowMs) : nowMs
  const fromAttendance = lastParticipantDepartureMs(meeting, attendanceRows, fallback)
  const endedAt = Math.max(started, Math.min(nowMs, lastActiveMs ? Math.max(started, Math.min(lastActiveMs, nowMs)) : fromAttendance))
  return { action: 'end', reason: 'solo_idle_timeout', endedAt }
}
