import { z } from 'zod'
import { get, put, all, atomic, db, hash, check, audit, now, signal, member, visibleTasks } from './db.js'
import { cfg } from './config.ts'
import { ports, sourcePlan, directoryBatch, version } from './integration-contracts.ts'
type SourcePlan = z.output<typeof sourcePlan>
type DirectoryDepartment = z.output<typeof directoryBatch>['departments'][number]
type DirectoryMember = z.output<typeof directoryBatch>['members'][number]
type DirectoryLink = { uid: string; subject: string; departmentId?: string | null }
type DirectoryRecord = {
  id: string
  sequence: number
  links: DirectoryLink[]
  departments: DirectoryDepartment[]
  updated?: number
}
type IntegrationPlan = { id: string; revision: number; sources: SourcePlan }
type User = {
  id: string
  admin?: boolean
  aliases?: string[]
  department?: string
  name?: string
  position?: string
  disabled?: boolean
  [key: string]: unknown
}
type DirectoryChange = {
  uid: string
  subject?: string
  binding?: boolean
  before: Record<string, string | boolean> | null
  after: Record<string, string | boolean> | null
}
type Meeting = { id: string; status: string; blocked: string[] }
type Task = { id: string; owner: string; host: string; collaborators?: string[]; mid: string }
type ReportSnapshot = { project_id: string; period: string; from_day: string }
type ProjectScope = { meetings: Array<{ id: string }> }
type MessageKind = 'invitation' | 'task' | 'report'
const planId = 'integrations:v1'
const tenant = (source: string) => 'directory:v1:' + source
const readPlan = async (): Promise<IntegrationPlan> => {
  const current = (await get('meta', planId)) as IntegrationPlan | undefined
  return current || { id: planId, revision: 0, sources: sourcePlan.parse({}) }
}
const readDirectory = async (source: string): Promise<DirectoryRecord> => {
  const current = (await get('meta', tenant(source))) as DirectoryRecord | undefined
  return current || { id: tenant(source), sequence: 0, links: [], departments: [] }
}
const unique = (s: SourcePlan): string[] =>
  [...new Set(Object.values(s).flat().filter((value): value is string => Boolean(value)))]
const guard = (ok: unknown, msg: string) => check(ok, msg, 409)
export async function configuration() {
  const { revision, sources } = await readPlan()
  const directories = await Promise.all(
    unique(sources).map(async (source) => {
      const d = await readDirectory(source)
      return { source, sequence: d.sequence, people: d.links.length, departments: d.departments.length }
    }),
  )
  return {
    revision,
    sources,
    directories,
    runtime: {
      login: 'local',
      tasks: cfg.taskApi ? 'http-v1' : 'local',
      events: cfg.hook ? 'webhook' : 'local',
    },
  }
}
export async function saveSources(actor: string, input: unknown) {
  const data = z.strictObject({ revision: version, sources: sourcePlan }).parse(input)
  return atomic(async () => {
    const current = await readPlan()
    guard(current.revision === data.revision, '接入配置已更新，请重新打开')
    check(new Set(data.sources.business).size === data.sources.business.length, '业务系统来源重复')
    const changed = (Object.keys(current.sources) as Array<keyof SourcePlan>).filter(
      (k) => JSON.stringify(current.sources[k]) !== JSON.stringify(data.sources[k]),
    )
    if (changed.length) {
      await put('meta', { id: planId, revision: current.revision + 1, sources: data.sources })
      await audit(null, actor, '更新接入来源', changed.join('、'))
    }
    return configuration()
  })
}

function mergeDepartments(old: DirectoryDepartment[], changes: DirectoryDepartment[]) {
  const tree = new Map(old.map((d) => [d.id, d]))
  check(new Set(changes.map((d) => d.id)).size === changes.length, '部门编号重复')
  for (const d of changes) tree.set(d.id, d)
  for (const d of changes) {
    const seen = new Set()
    let node: DirectoryDepartment | undefined = d
    while (node) {
      check(!seen.has(node.id), '部门上下级存在循环')
      seen.add(node.id)
      if (!node.parent) break
      node = tree.get(node.parent)
      check(node, '未找到上级部门')
    }
  }
  return tree
}

const fields = ['name', 'department', 'position', 'disabled'] as const
const summary = (user?: User | null): Record<string, string | boolean> | null =>
  user ? Object.fromEntries(fields.map((k) => [k, user[k] ?? (k === 'disabled' ? false : '')])) : null
function authorize(ok: unknown, field: string) {
  check(ok, '当前来源无权维护' + field, 403)
}
export async function importDirectory(actor: string, input: unknown) {
  const { batch: b, confirmation } = z
    .strictObject({ batch: directoryBatch, confirmation: z.string().length(64).optional() })
    .parse(input)
  return atomic(async () => {
    const { revision, sources } = await readPlan()
    const { source, sequence, members, departments } = b
    guard(revision === b.revision, '来源已变更，请重新预览')
    authorize(unique(sources).includes(source), '该目录')
    if (departments.length) authorize(sources.organization === source, '组织架构')
    check(members.length + departments.length > 0, '目录批次为空')
    const d = await readDirectory(source)
    guard(sequence > d.sequence, '该批次已处理或版本过旧')
    const tree = mergeDepartments(d.departments, departments)
    const byId = new Map<string, DirectoryLink>(d.links.map((l) => [l.uid, l]))
    const bySubject = new Map(d.links.map((l) => [l.subject, l.uid]))
    const seen = new Set()
    const users = new Map<string, User>((await all('user') as User[]).map((u) => [u.id, u]))
    const changes: DirectoryChange[] = [],
      updates: User[] = []
    for (const row of members) {
      check(!seen.has(row.uid), '同一批次不能重复提交账号')
      seen.add(row.uid)
      const old = users.get(row.uid)
      guard(row.create ? !old : !!old, '请明确区分新增和已有账号，核对内部 ID')
      check(!old?.admin, '管理员账号不参与目录同步', 403)
      const link = byId.get(row.uid)
      guard(
        (!link || link.subject === row.subject) &&
          (!bySubject.has(row.subject) || bySubject.get(row.subject) === row.uid),
        '外部身份与已有绑定冲突',
      )
      if (row.create || row.name !== undefined || row.enabled !== undefined)
        authorize(sources.people === source, '人员及启停状态')
      if (row.position !== undefined) authorize(sources.positions === source, '岗位')
      if (row.departmentId !== undefined) authorize(sources.organization === source, '部门归属')
      if (row.create)
        check(
          row.name && !/^(rec-|guest-)|^(system|office|__proto__|constructor|prototype)$/.test(row.uid),
          '请填写姓名并使用有效的新账号',
        )
      const user: User = old ? { ...old } : { id: row.uid, admin: false, aliases: [], department: '' }
      if (row.name) user.name = row.name
      if (row.position !== undefined) user.position = row.position || ''
      if (row.enabled !== undefined) user.disabled = !row.enabled
      const next: DirectoryLink = { ...link, uid: row.uid, subject: row.subject }
      if (row.departmentId !== undefined) next.departmentId = row.departmentId
      const departmentId = next.departmentId
      if (sources.organization === source && departmentId !== undefined) {
        check(departmentId === null || tree.has(departmentId), '成员所属部门不存在')
        user.department = departmentId === null ? '' : tree.get(departmentId)?.name || ''
      }
      byId.set(row.uid, next)
      bySubject.set(row.subject, row.uid)
      changes.push({
        uid: row.uid,
        subject: row.subject,
        binding: !link,
        before: summary(old),
        after: summary(user),
      })
      updates.push(user)
    }
    // Propagate a department rename even if no personnel delta is present.
    const renamed = new Set(
      departments
        .filter((a) => d.departments.some((x) => x.id === a.id && x.name !== a.name))
        .map((a) => a.id),
    )
    for (const link of d.links) {
      const departmentId = link.departmentId
      if (seen.has(link.uid) || !departmentId || !renamed.has(departmentId)) continue
      const old = users.get(link.uid)
      if (!old || old.admin) continue
      const user: User = { ...old, department: tree.get(departmentId)?.name || '' }
      changes.push({ uid: user.id, before: summary(old), after: summary(user) })
      updates.push(user)
    }
    const proof = hash(JSON.stringify([actor, b, d.sequence, changes]))
    if (!confirmation) return { changes, departments, confirmation: proof }
    guard(confirmation === proof, '人员或批次发生变化，请重新预览')
    for (const user of updates) {
      if (user.disabled) {
        await db.prepare('DELETE FROM sessions WHERE uid=?').run(user.id)
        await db.prepare('DELETE FROM report_subscriptions WHERE owner_id=?').run(user.id)
      }
      await put('user', user)
      signal(user.id)
    }
    await put('meta', {
      id: d.id,
      sequence,
      departments: [...tree.values()],
      links: [...byId.values()],
      updated: now(),
    })
    await audit(
      null,
      actor,
      '应用企业目录',
      source + ' · #' + sequence + ' · ' + updates.length + ' 人 · ' + departments.length + ' 部门',
    )
    return { applied: updates.length, sequence }
  })
}

// No matching by display name, email or an unverified client-supplied identity.
export async function resolveVerifiedIdentity(input: unknown) {
  const { source, subject } = ports.verifiedIdentity.parse(input)
  if ((await readPlan()).sources.login !== source) return null
  const link = (await readDirectory(source)).links.find((x) => x.subject === subject)
  const user = link && ((await get('user', link.uid)) as User | undefined)
  return user && !user.disabled && !user.admin ? user.id : null
}
export async function messageFor(kind: MessageKind, uid: string, resourceId: string, eventId: string) {
  const { sources } = await readPlan()
  const source = kind === 'report' ? sources.reports : sources.messages
  const user = await get('user', uid)
  if (!source || !user || user.disabled) return null
  if (kind === 'invitation') {
    const m = (await get('meeting', resourceId)) as Meeting | undefined
    if (!m || !['scheduled', 'live'].includes(m.status) || !member(m, uid) || m.blocked.includes(uid))
      return null
  } else if (kind === 'task') {
    const t = (await visibleTasks(uid) as Task[]).find((t) => t.id === resourceId)
    if (!t || ![t.owner, t.host, ...(t.collaborators || [])].includes(uid)) return null
    const m = (await get('meeting', t.mid)) as Meeting | undefined
    if (!m || m.blocked.includes(uid) || m.status !== 'published') return null
  } else if (kind === 'report') {
    const snap = await db
      .prepare('SELECT project_id,period,from_day FROM report_snapshots WHERE owner_id=? AND id=?')
      .get(uid, resourceId) as ReportSnapshot | undefined
    if (!snap) return null
    const { readReport } = await import('./reports.js')
    await readReport(uid, {
      project: snap.project_id,
      date: snap.from_day,
      period: snap.period,
      snapshot: resourceId,
    })
  }
  const recipient = (await readDirectory(source)).links.find((x) => x.uid === uid)?.subject
  return recipient ? ports.message.parse({ source, eventId, recipient, kind, resourceId }) : null
}
export async function businessReference(actor: string, input: unknown) {
  const ref = ports.businessRef.parse(input)
  authorize((await readPlan()).sources.business.includes(ref.source), '业务关联')
  const user = (await get('user', actor)) as User | undefined
  authorize(user && !user.disabled, '业务关联')
  const { projectIndex } = await import('./issues.js')
  const scope = (await projectIndex(ref.projectId, actor)) as ProjectScope
  authorize(
    scope.meetings.some((m) => !ref.meetingId || m.id === ref.meetingId),
    '业务关联',
  )
  return ref
}
