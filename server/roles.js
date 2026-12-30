import { z } from 'zod'
import { atomic, check, get, update, notice, audit, member, signal } from './db.js'

// host remains the immutable creator, including for legacy meetings and tasks.
export const chair = (m) => m.chair || m.host
export const eligible = (m, uid) =>
  !!uid && !uid.startsWith('guest-') && !uid.startsWith('rec-') && member(m, uid) && !m.blocked?.includes(uid)
export const manages = (m, uid) => m.status === 'live' && uid === chair(m) && eligible(m, uid)
export const canReview = (m, uid) =>
  m.status === 'review' && (uid === m.host || (uid === chair(m) && eligible(m, uid)))
export const signalManagers = (m) => signal(chair(m))
export const signalRoom = (m) => {
  for (const uid of new Set([m.host, m.chair, ...(m.participants || [])])) {
    if (eligible(m, uid)) signal(uid)
  }
}
export const permissions = (m, uid) => ({
  manage: manages(m, uid),
  invite: ['live', 'scheduled'].includes(m.status) && eligible(m, uid),
  review: canReview(m, uid),
})
export const roleChange = z.object({
  op: z.literal('transfer'),
  uid: z.string().min(1).max(64),
  roleRev: z.number().int().nonnegative(),
})
async function logRole(m, actor, label, detail, recipients) {
  m.roleRev = (m.roleRev || 0) + 1
  await update(m, false)
  await audit(m.id, actor, label, '#' + m.roleRev + ' · ' + detail)
  for (const uid of new Set(recipients.filter(Boolean))) {
    await notice(uid, m.id, label + ' · ' + detail + ' · ' + m.title)
  }
}
async function transfer(m, actor, target, automatic) {
  const previous = chair(m)
  m.chair = target
  delete m.cohosts
  delete m.reviewer
  await logRole(m, actor, automatic ? '自动接管主持' : '转交主持', previous + ' → ' + target, [
    previous,
    target,
    m.host,
  ])
}
// Caller holds the meeting transition lock, and authorization is rechecked inside the transaction.
export async function changeRole(mid, actor, change, online) {
  const { uid, roleRev } = roleChange.parse(change)
  return atomic(async () => {
    const m = await get('meeting', mid)
    check(m && manages(m, actor), '只有当前主持人可在会议中转交', 403)
    check(roleRev === (m.roleRev || 0), '主持人已变更，请刷新后重试', 409)
    check(actor !== uid && eligible(m, uid), '请选择其他内部参会人')
    check(!(await get('user', uid))?.disabled, '账号已停用', 409)
    check(online.has(uid), '对方未在线，请重新选择', 409)
    return transfer(m, actor, uid, false)
  })
}

// Use confirmed LiveKit observations. Missing samples, restarts and chair changes start a new grace period.
export function successionTimer() {
  const absent = new Map()
  return {
    clear: (mid) => absent.delete(mid),
    prune: (ids) => {
      for (const mid of absent.keys()) if (!ids.has(mid)) absent.delete(mid)
    },
    observe(m, online, time) {
      const current = chair(m)
      if (m.status !== 'live' || online.has(current)) {
        absent.delete(m.id)
        return false
      }
      let entry = absent.get(m.id)
      if (
        !entry ||
        entry.chair !== current ||
        entry.revision !== (m.roleRev || 0) ||
        time - entry.last > 15000 ||
        time < entry.last
      ) {
        entry = { chair: current, revision: m.roleRev || 0, since: time }
        absent.set(m.id, entry)
      }
      entry.last = time
      return time - entry.since >= 60000 && online.size > 0
    },
  }
}
export async function succeed(snapshot, online) {
  return atomic(async () => {
    const m = await get('meeting', snapshot.id)
    if (
      !m ||
      m.status !== 'live' ||
      chair(m) !== chair(snapshot) ||
      online.has(chair(m)) ||
      (m.roleRev || 0) !== (snapshot.roleRev || 0)
    )
      return false
    // LiveKit IDs arrive ordered by join time. Recheck membership against the locked document.
    for (const uid of online) {
      if (!eligible(m, uid) || (await get('user', uid))?.disabled) continue
      await transfer(m, 'system', uid, true)
      return true
    }
    return false
  })
}
