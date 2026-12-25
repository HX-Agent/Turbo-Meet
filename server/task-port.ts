import { createHash } from 'node:crypto'
import { z } from 'zod'

// One optional outbound connection, many local projects. A connector translates this
// contract to the vendor API and resolves internal user IDs in its own tenant.
const identifier = z.string().min(1).max(120)
const revision = z.number().int().positive()
export const taskCommand = z.strictObject({
  id: identifier,
  title: z.string().min(1).max(500),
  project_id: identifier,
  owner: identifier,
  due: z.iso.date(),
  collaborators: z.array(identifier).max(200),
  meeting_id: identifier,
  revision,
})
export const taskReceipt = z.object({
  id: identifier.optional(),
  external_id: z.union([z.string().trim().min(1).max(256), z.number().int().nonnegative()]),
  revision,
  status: z.enum(['pending', 'doing', 'blocked', 'done', 'delay', 'wrong', 'cancelled']),
  due: z.iso.date().optional(),
  note: z.string().trim().max(600).optional(),
  url: z.string().max(2048).optional(),
})
export type TaskConfig = {
  taskApi?: string
  serverMode: boolean
  taskToken?: string
  taskConnection?: string
  taskLabel?: string
  taskProjects?: string[] | null
}
export type TaskDelivery = { key: string; label?: string; revision?: number }
export type TaskRecord = {
  id: string
  title: string
  project_id: string
  owner: string
  due: string
  collaborators: string[]
  mid: string
  history: unknown[]
  external_id?: string | number
  delivery?: TaskDelivery
  sync?: string
}
export type TaskReceipt = z.output<typeof taskReceipt> & { external_id: string }

function validUrl(value: string, local = false) {
  try {
    const u = new URL(value)
    return (
      !u.username &&
      !u.password &&
      (u.protocol === 'https:' ||
        (local && u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))
    )
  } catch {
    return false
  }
}

export function validateTaskConfig(c: TaskConfig) {
  if (!c.taskApi) return
  if (!validUrl(c.taskApi, !c.serverMode) || /[?#\\]/.test(c.taskApi))
    throw Error('TASK_API 须为无账号、查询参数或片段的 HTTPS 根地址')
  if (!c.taskToken?.trim()) throw Error('请配置 TASK_TOKEN 或 TASK_TOKEN_FILE')
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(c.taskConnection || '')) throw Error('请配置独立的 TASK_CONNECTION 标识')
  if (c.taskLabel && !/^[^\p{C}]{1,40}$/u.test(c.taskLabel)) throw Error('请检查 TASK_LABEL')
  if (
    (c.serverMode || c.taskProjects != null) &&
    !z.array(identifier).min(1).safeParse(c.taskProjects).success
  )
    throw Error('请用 TASK_PROJECTS 明确允许外发的项目列表')
}

export function destination(c: TaskConfig, project: string) {
  if (!c.taskApi || (c.taskProjects && !c.taskProjects.includes(project))) return null
  const key = createHash('sha256')
    .update(JSON.stringify(['http-v1', c.taskConnection, c.taskApi]))
    .digest('hex')
  return { key, label: c.taskLabel || '外部任务系统' }
}
// Pre-upgrade external records have no trustworthy tenant binding. Keep them read-only.
export const externalTask = (t: TaskRecord) => Boolean(t.delivery || t.external_id || t.sync)
export const connected = (c: TaskConfig, t: TaskRecord) => !!t.delivery?.key && t.delivery.key === destination(c, t.project_id)?.key

function fail(reason: string, permanent = true): never {
  throw Object.assign(Error('工单' + reason), { permanent })
}
async function receipt(response: Response, t: TaskRecord): Promise<TaskReceipt> {
  if (!response.ok)
    fail(
      '接口返回 ' + response.status,
      response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status),
    )
  let parsed
  try {
    parsed = taskReceipt.safeParse(await response.json())
  } catch {
    fail('响应不是有效 JSON')
  }
  if (!parsed.success) fail('响应字段不符合协议')
  const data = parsed.data
  data.external_id = String(data.external_id)
  if ((data.id && data.id !== t.id) || (t.external_id && String(t.external_id) !== data.external_id))
    fail('编号不匹配，已暂停同步')
  if (data.url && !validUrl(data.url)) fail('链接必须为 HTTPS 且不含账号')
  if (['blocked', 'wrong', 'delay', 'cancelled'].includes(data.status) && !data.note) fail('状态变更缺少原因')
  if (data.status === 'delay' && !data.due) fail('延期缺少截止日期')
  return data as TaskReceipt
}

// revision acknowledges the last outgoing meeting change. Polling progress can
// append history without changing the revision the remote side acknowledged.
export async function exchangeTask(c: TaskConfig, t: TaskRecord, write: boolean, jobId: string): Promise<TaskReceipt> {
  if (!connected(c, t)) fail('原连接不可用，请核对项目授权和原连接后重试')
  const url = c.taskApi + '/tasks/' + encodeURIComponent(t.id)
  const headers = {
    authorization: 'Bearer ' + c.taskToken,
    'X-AMeet-Connection': c.taskConnection || '',
    accept: 'application/json',
  }
  const options: RequestInit = { headers, redirect: 'error', signal: AbortSignal.timeout(15000) }
  const expected = write ? t.history.length : t.delivery?.revision
  if (expected == null) fail('缺少外部记录版本')
  const response = await fetch(url, options)
  if (response.status === 404) {
    if (!write || t.external_id || t.delivery?.revision != null) fail('原记录不存在，已阻止重复创建')
  } else {
    const remote = await receipt(response, t)
    if (remote.revision === expected) return remote
    if (!write || !t.external_id || remote.revision !== t.delivery?.revision || remote.revision >= expected)
      fail('版本冲突，请核对原记录')
    if (['done', 'cancelled'].includes(remote.status)) fail('已在外部结束，禁止覆盖')
  }
  const { id, title, project_id, owner, due, collaborators, mid } = t
  const command = taskCommand.parse({
    id,
    title,
    project_id,
    owner,
    due,
    collaborators,
    meeting_id: mid,
    revision: expected,
  })
  const result = await receipt(
    await fetch(url, {
      ...options,
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': jobId },
      body: JSON.stringify(command),
    }),
    t,
  )
  if (result.revision !== expected) fail('写入回执版本不一致')
  return result
}
