import { z } from 'zod'
import { atomic, audit, check, get, hash, id, now, people, put } from './db.js'
import {
  INTEGRATION_CONTRACT_VERSION,
  exchangeErrorV1,
  identityMappingV1,
  taskExchangeReceiptV1,
  taskExchangeV1,
  type ExchangeErrorCode,
  type ExchangeErrorV1,
  type IdentityMappingV1,
  type TaskExchangeReceiptV1,
  type TaskExchangeV1,
} from './integration-contracts.ts'

export const SANDBOX_META_ID = 'integration-sandbox:v1'
export const DEFAULT_SANDBOX_TENANT = 'tenant-demo-01'
export const DEFAULT_SANDBOX_SOURCE = 'mock-office'

export type SandboxFault = 'none' | 'duplicate' | 'failed' | 'unauthorized' | 'timeout'

export type SandboxIdentityRecord = {
  tenantId: string
  source: string
  externalSubject: string
  internalUid: string
  departmentId: string | null
  enabled: boolean
  revoked: boolean
  revision: number
  expiresAt?: number
  updatedAt: number
}

export type SandboxTaskRecord = {
  tenantId: string
  source: string
  taskId: string
  externalId: string
  meetingId: string
  projectId: string
  revision: number
  status: TaskExchangeV1['payload']['status']
  title: string
  owner: string
  due: string
  collaborators: string[]
  updatedAt: number
}

export type SandboxEventRecord = {
  id: string
  direction: 'inbound' | 'outbound'
  kind: 'identity_bind' | 'identity_resolve' | 'identity_revoke' | 'task_dispatch' | 'receipt_apply' | 'resource_query'
  requestId: string
  idempotencyKey?: string
  tenantId: string
  source: string
  outcome: 'accepted' | 'duplicate' | 'rejected' | 'conflict' | 'timeout' | 'failed'
  code?: ExchangeErrorCode
  summary: string
  occurredAt: number
}

type IdempotentEntry = {
  fingerprint: string
  response: Record<string, unknown>
}

export type SandboxState = {
  id: string
  mode: 'local'
  enabled: boolean
  tenantId: string
  source: string
  allowedProjects: string[]
  identities: Record<string, SandboxIdentityRecord>
  tasks: Record<string, SandboxTaskRecord>
  idempotency: Record<string, IdempotentEntry>
  events: SandboxEventRecord[]
  updatedAt: number
}

type UserLike = {
  id: string
  name?: string
  department?: string
  admin?: boolean
  disabled?: boolean
}

export type SandboxResult<T> =
  | { ok: true; data: T; event: SandboxEventRecord }
  | { ok: false; error: ExchangeErrorV1; event: SandboxEventRecord }

const defaultState = (): SandboxState => ({
  id: SANDBOX_META_ID,
  mode: 'local',
  enabled: true,
  tenantId: DEFAULT_SANDBOX_TENANT,
  source: DEFAULT_SANDBOX_SOURCE,
  allowedProjects: ['试点', '电机测试台架', '日常协作'],
  identities: {},
  tasks: {},
  idempotency: {},
  events: [],
  updatedAt: now(),
})

function makeError(params: {
  requestId: string
  idempotencyKey?: string
  tenantId: string
  source: string
  revision?: number
  code: ExchangeErrorCode
  message: string
  retryable: boolean
  details?: Array<{ path: string; issue: string }>
}): ExchangeErrorV1 {
  return exchangeErrorV1.parse({
    schemaVersion: INTEGRATION_CONTRACT_VERSION,
    requestId: params.requestId,
    ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
    tenantId: params.tenantId,
    source: params.source,
    revision: params.revision ?? 0,
    code: params.code,
    message: params.message,
    retryable: params.retryable,
    details: params.details ?? [],
    occurredAt: now(),
  })
}

function recordEvent(
  state: SandboxState,
  entry: Omit<SandboxEventRecord, 'id' | 'occurredAt'>,
): SandboxEventRecord {
  const event: SandboxEventRecord = {
    ...entry,
    id: id(),
    occurredAt: now(),
  }
  state.events = [event, ...state.events].slice(0, 200)
  state.updatedAt = event.occurredAt
  return event
}

function identityKey(tenantId: string, source: string, externalSubject: string) {
  return tenantId + '::' + source + '::' + externalSubject
}

function taskKey(tenantId: string, source: string, taskId: string) {
  return tenantId + '::' + source + '::' + taskId
}

export function fixedIntegrationFixtures(baseTime = Date.now()) {
  return {
    tenantId: DEFAULT_SANDBOX_TENANT,
    source: DEFAULT_SANDBOX_SOURCE,
    identityBind: {
      schemaVersion: INTEGRATION_CONTRACT_VERSION,
      requestId: 'req-id-bind-001',
      idempotencyKey: 'idem-id-bind-001',
      tenantId: DEFAULT_SANDBOX_TENANT,
      source: DEFAULT_SANDBOX_SOURCE,
      externalSubject: 'ext-user-li-001',
      internalUid: 'u1',
      departmentId: 'dept-proc',
      enabled: true,
      revision: 1,
      occurredAt: baseTime,
    } satisfies IdentityMappingV1,
    taskCreate: {
      schemaVersion: INTEGRATION_CONTRACT_VERSION,
      eventId: 'evt-task-create-001',
      requestId: 'req-task-create-001',
      idempotencyKey: 'idem-task-create-001',
      tenantId: DEFAULT_SANDBOX_TENANT,
      source: DEFAULT_SANDBOX_SOURCE,
      action: 'create',
      taskId: 'task-demo-001',
      meetingId: 'meeting-demo-001',
      projectId: '试点',
      revision: 1,
      actorUid: 'u0',
      occurredAt: baseTime,
      payload: {
        title: '确认变频器到货周期',
        owner: 'u1',
        due: '2027-01-15',
        collaborators: ['u2'],
        status: 'pending',
      },
    } satisfies TaskExchangeV1,
    taskReceipt: {
      schemaVersion: INTEGRATION_CONTRACT_VERSION,
      receiptId: 'rcpt-task-001',
      requestId: 'req-receipt-001',
      idempotencyKey: 'idem-receipt-001',
      tenantId: DEFAULT_SANDBOX_TENANT,
      source: DEFAULT_SANDBOX_SOURCE,
      taskId: 'task-demo-001',
      externalId: 'sim-ext-task-demo-001',
      revision: 1,
      status: 'doing',
      outcome: 'accepted',
      due: '2027-01-15',
      note: '已在本地模拟办公端接收',
      actorSubject: 'ext-user-li-001',
      occurredAt: baseTime + 1000,
    } satisfies TaskExchangeReceiptV1,
  }
}

export async function readSandboxState(): Promise<SandboxState> {
  const saved = (await get('meta', SANDBOX_META_ID)) as SandboxState | undefined
  if (!saved) return defaultState()
  return {
    ...defaultState(),
    ...saved,
    mode: 'local',
  }
}

async function saveSandboxState(state: SandboxState): Promise<SandboxState> {
  await put('meta', state)
  return state
}

const configPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  tenantId: z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N}_.-]{1,48}$/u)
    .optional(),
  source: z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N}_.-]{1,48}$/u)
    .optional(),
  allowedProjects: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  reset: z.boolean().optional(),
})

export async function configureSandbox(actor: string, input: unknown): Promise<SandboxState> {
  const patch = configPatchSchema.parse(input)
  return atomic(async () => {
    const state = patch.reset ? defaultState() : await readSandboxState()
    if (patch.enabled !== undefined) state.enabled = patch.enabled
    if (patch.tenantId !== undefined) state.tenantId = patch.tenantId
    if (patch.source !== undefined) state.source = patch.source
    if (patch.allowedProjects !== undefined) state.allowedProjects = [...new Set(patch.allowedProjects)]
    state.updatedAt = now()
    await saveSandboxState(state)
    await audit(
      null,
      actor,
      patch.reset ? '重置本地联调夹具' : '更新本地联调夹具配置',
      state.source + ' · ' + state.tenantId + ' · ' + (state.enabled ? '已启用' : '已停用'),
    )
    return state
  })
}

function zodErrorDetails(err: z.ZodError) {
  return err.issues.slice(0, 20).map((issue) => ({
    path: issue.path.join('.') || '$',
    issue: issue.message.slice(0, 280),
  }))
}

export async function bindLocalIdentity(
  actor: string,
  input: unknown,
  fault: SandboxFault = 'none',
): Promise<SandboxResult<SandboxIdentityRecord>> {
  return atomic(async () => {
    const state = await readSandboxState()
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const fallbackReq = typeof raw.requestId === 'string' && raw.requestId ? raw.requestId : 'req-' + id()
    const fallbackIdem = typeof raw.idempotencyKey === 'string' && raw.idempotencyKey ? raw.idempotencyKey : undefined

    const parsed = identityMappingV1.safeParse(input)
    if (!parsed.success) {
      const error = makeError({
        requestId: fallbackReq,
        idempotencyKey: fallbackIdem,
        tenantId: state.tenantId,
        source: state.source,
        code: 'VALIDATION_ERROR',
        message: '身份映射字段校验失败',
        retryable: false,
        details: zodErrorDetails(parsed.error),
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'identity_bind',
        requestId: error.requestId,
        idempotencyKey: error.idempotencyKey,
        tenantId: error.tenantId,
        source: error.source,
        outcome: 'rejected',
        code: error.code,
        summary: error.message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    const req = parsed.data
    const failWith = async (
      code: ExchangeErrorCode,
      message: string,
      retryable: boolean,
      outcome: SandboxEventRecord['outcome'] = 'rejected',
      revision = req.revision,
    ): Promise<SandboxResult<SandboxIdentityRecord>> => {
      const error = makeError({
        requestId: req.requestId,
        idempotencyKey: req.idempotencyKey,
        tenantId: req.tenantId,
        source: req.source,
        revision,
        code,
        message,
        retryable,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'identity_bind',
        requestId: req.requestId,
        idempotencyKey: req.idempotencyKey,
        tenantId: req.tenantId,
        source: req.source,
        outcome,
        code,
        summary: message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    if (!state.enabled) return failWith('ADAPTER_DISABLED', '本地身份适配器已停用，本地功能不受影响', false)
    if (fault === 'unauthorized') return failWith('FORBIDDEN', '模拟身份来源授权被拒', false)
    if (fault === 'timeout') return failWith('TIMEOUT', '模拟身份映射超时', true, 'timeout')
    if (fault === 'failed') return failWith('VALIDATION_ERROR', '模拟身份适配器处理失败', true, 'failed')
    if (req.tenantId !== state.tenantId) return failWith('TENANT_MISMATCH', '租户标识与当前配置不匹配', false)
    if (req.source !== state.source) return failWith('FORBIDDEN', '来源系统未被授权同步身份', false)

    const idemKey = 'identity_bind::' + req.tenantId + '::' + req.source + '::' + req.idempotencyKey
    const fingerprint = hash(
      JSON.stringify({
        externalSubject: req.externalSubject,
        internalUid: req.internalUid,
        departmentId: req.departmentId ?? null,
        enabled: req.enabled,
        revision: req.revision,
        expiresAt: req.expiresAt ?? null,
      }),
    )
    const prior = state.idempotency[idemKey]
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        return failWith('IDEMPOTENCY_CONFLICT', '幂等键已用于不同身份映射参数', false, 'conflict')
      const data = prior.response as SandboxIdentityRecord
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'identity_bind',
        requestId: req.requestId,
        idempotencyKey: req.idempotencyKey,
        tenantId: req.tenantId,
        source: req.source,
        outcome: 'duplicate',
        summary: '重复身份映射请求，返回已有绑定 ' + data.internalUid,
      })
      await saveSandboxState(state)
      return { ok: true, data, event }
    }

    const user = (await get('user', req.internalUid)) as UserLike | undefined
    if (!user) return failWith('NOT_FOUND', '内部账号不存在：' + req.internalUid, false)
    if (user.admin) return failWith('FORBIDDEN', '管理员账号不参与外部身份映射', false)
    if (user.disabled) return failWith('DISABLED_ACCOUNT', '内部账号已停用，禁止绑定', false)

    const key = identityKey(req.tenantId, req.source, req.externalSubject)
    const existing = state.identities[key]
    if (existing && req.revision < existing.revision)
      return failWith('VERSION_CONFLICT', '身份映射版本过旧，拒绝覆盖', false, 'conflict', existing.revision)

    // Prevent binding the same internalUid to a different external subject in the same tenant/source
    for (const rec of Object.values(state.identities)) {
      if (
        rec.tenantId === req.tenantId &&
        rec.source === req.source &&
        rec.internalUid === req.internalUid &&
        rec.externalSubject !== req.externalSubject &&
        !rec.revoked
      )
        return failWith('VERSION_CONFLICT', '内部账号已绑定其他外部主体', false, 'conflict', rec.revision)
    }

    const record: SandboxIdentityRecord = {
      tenantId: req.tenantId,
      source: req.source,
      externalSubject: req.externalSubject,
      internalUid: req.internalUid,
      departmentId: req.departmentId ?? null,
      enabled: req.enabled,
      revoked: false,
      revision: req.revision,
      ...(req.expiresAt ? { expiresAt: req.expiresAt } : {}),
      updatedAt: now(),
    }
    state.identities[key] = record
    state.idempotency[idemKey] = { fingerprint, response: record }
    const event = recordEvent(state, {
      direction: 'inbound',
      kind: 'identity_bind',
      requestId: req.requestId,
      idempotencyKey: req.idempotencyKey,
      tenantId: req.tenantId,
      source: req.source,
      outcome: fault === 'duplicate' ? 'duplicate' : 'accepted',
      summary: '身份映射完成 · ' + req.externalSubject + ' → ' + req.internalUid + ' (v' + req.revision + ')',
    })
    await saveSandboxState(state)
    await audit(null, actor, '本地联调身份映射', req.source + ' · ' + req.internalUid + ' · ' + req.requestId)
    return { ok: true, data: record, event }
  })
}

export async function revokeLocalIdentity(
  actor: string,
  input: { tenantId: string; source: string; externalSubject: string; requestId: string; reason?: string },
): Promise<SandboxResult<SandboxIdentityRecord>> {
  return atomic(async () => {
    const state = await readSandboxState()
    const key = identityKey(input.tenantId, input.source, input.externalSubject)
    const existing = state.identities[key]
    if (!existing) {
      const error = makeError({
        requestId: input.requestId,
        tenantId: input.tenantId,
        source: input.source,
        code: 'NOT_FOUND',
        message: '未找到可撤销的身份映射',
        retryable: false,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'identity_revoke',
        requestId: input.requestId,
        tenantId: input.tenantId,
        source: input.source,
        outcome: 'rejected',
        code: error.code,
        summary: error.message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }
    existing.revoked = true
    existing.enabled = false
    existing.revision += 1
    existing.updatedAt = now()
    const event = recordEvent(state, {
      direction: 'inbound',
      kind: 'identity_revoke',
      requestId: input.requestId,
      tenantId: input.tenantId,
      source: input.source,
      outcome: 'accepted',
      summary: '已撤销身份绑定 · ' + existing.internalUid + (input.reason ? ' · ' + input.reason : ''),
    })
    await saveSandboxState(state)
    await audit(null, actor, '撤销本地联调身份', existing.source + ' · ' + existing.internalUid)
    return { ok: true, data: existing, event }
  })
}

export async function resolveLocalIdentity(input: {
  tenantId: string
  source: string
  externalSubject: string
  requestId: string
}): Promise<
  SandboxResult<{
    tenantId: string
    source: string
    externalSubject: string
    internalUid: string
    department: string
    revision: number
  }>
> {
  return atomic(async () => {
    const state = await readSandboxState()
    const reject = async (code: ExchangeErrorCode, message: string) => {
      const error = makeError({
        requestId: input.requestId,
        tenantId: input.tenantId,
        source: input.source,
        code,
        message,
        retryable: false,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'identity_resolve',
        requestId: input.requestId,
        tenantId: input.tenantId,
        source: input.source,
        outcome: 'rejected',
        code,
        summary: message,
      })
      await saveSandboxState(state)
      return { ok: false as const, error, event }
    }
    if (!state.enabled) return reject('ADAPTER_DISABLED', '本地身份适配器已停用')
    if (input.tenantId !== state.tenantId) return reject('TENANT_MISMATCH', '跨租户身份解析被拒绝')
    if (input.source !== state.source) return reject('FORBIDDEN', '未授权的来源系统')
    const rec = state.identities[identityKey(input.tenantId, input.source, input.externalSubject)]
    if (!rec) return reject('NOT_FOUND', '外部身份未绑定')
    if (rec.revoked || !rec.enabled) return reject('REVOKED', '该外部身份授权已撤销')
    if (rec.expiresAt && rec.expiresAt <= now()) return reject('UNAUTHORIZED', '外部身份授权已过期')
    const user = (await get('user', rec.internalUid)) as UserLike | undefined
    if (!user || user.disabled || user.admin) return reject('DISABLED_ACCOUNT', '对应内部账号已停用或不可用')
    const data = {
      tenantId: rec.tenantId,
      source: rec.source,
      externalSubject: rec.externalSubject,
      internalUid: rec.internalUid,
      department: user.department || '',
      revision: rec.revision,
    }
    const event = recordEvent(state, {
      direction: 'inbound',
      kind: 'identity_resolve',
      requestId: input.requestId,
      tenantId: input.tenantId,
      source: input.source,
      outcome: 'accepted',
      summary: '身份解析通过 · ' + rec.internalUid,
    })
    await saveSandboxState(state)
    return { ok: true, data, event }
  })
}

export async function dispatchLocalTask(
  actor: string,
  input: unknown,
  fault: SandboxFault = 'none',
): Promise<SandboxResult<TaskExchangeReceiptV1>> {
  return atomic(async () => {
    const state = await readSandboxState()
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const fallbackReq = typeof raw.requestId === 'string' && raw.requestId ? raw.requestId : 'req-' + id()
    const fallbackIdem = typeof raw.idempotencyKey === 'string' && raw.idempotencyKey ? raw.idempotencyKey : undefined

    const parsed = taskExchangeV1.safeParse(input)
    if (!parsed.success) {
      const error = makeError({
        requestId: fallbackReq,
        idempotencyKey: fallbackIdem,
        tenantId: state.tenantId,
        source: state.source,
        code: 'VALIDATION_ERROR',
        message: '任务交换字段校验失败',
        retryable: false,
        details: zodErrorDetails(parsed.error),
      })
      const event = recordEvent(state, {
        direction: 'outbound',
        kind: 'task_dispatch',
        requestId: error.requestId,
        idempotencyKey: error.idempotencyKey,
        tenantId: error.tenantId,
        source: error.source,
        outcome: 'rejected',
        code: error.code,
        summary: error.message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    const req = parsed.data
    const failWith = async (
      code: ExchangeErrorCode,
      message: string,
      retryable: boolean,
      outcome: SandboxEventRecord['outcome'] = 'rejected',
      revision = req.revision,
    ): Promise<SandboxResult<TaskExchangeReceiptV1>> => {
      const error = makeError({
        requestId: req.requestId,
        idempotencyKey: req.idempotencyKey,
        tenantId: req.tenantId,
        source: req.source,
        revision,
        code,
        message,
        retryable,
      })
      const event = recordEvent(state, {
        direction: 'outbound',
        kind: 'task_dispatch',
        requestId: req.requestId,
        idempotencyKey: req.idempotencyKey,
        tenantId: req.tenantId,
        source: req.source,
        outcome,
        code,
        summary: message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    if (!state.enabled) return failWith('ADAPTER_DISABLED', '本地任务适配器已停用，本地任务不受影响', false)
    if (fault === 'unauthorized') return failWith('FORBIDDEN', '模拟外部平台鉴权失败或越权拒绝', false)
    if (fault === 'timeout') return failWith('TIMEOUT', '模拟外部任务推送超时，可按原幂等键重试', true, 'timeout')
    if (fault === 'failed') return failWith('VALIDATION_ERROR', '模拟外部任务平台返回处理失败', true, 'failed')
    if (req.tenantId !== state.tenantId) return failWith('TENANT_MISMATCH', '租户范围不匹配，拒绝发送任务', false)
    if (req.source !== state.source) return failWith('FORBIDDEN', '目标任务来源未获授权', false)
    if (state.allowedProjects.length && !state.allowedProjects.includes(req.projectId))
      return failWith('FORBIDDEN', '项目未在允许同步范围内：' + req.projectId, false)

    const idemKey = 'task_dispatch::' + req.tenantId + '::' + req.source + '::' + req.idempotencyKey
    const fingerprint = hash(
      JSON.stringify({
        action: req.action,
        taskId: req.taskId,
        projectId: req.projectId,
        meetingId: req.meetingId,
        revision: req.revision,
        actorUid: req.actorUid,
        payload: req.payload,
      }),
    )
    const prior = state.idempotency[idemKey]
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        return failWith('IDEMPOTENCY_CONFLICT', '幂等键已被不同任务指令占用', false, 'conflict')
      const receipt = taskExchangeReceiptV1.parse({
        ...(prior.response as TaskExchangeReceiptV1),
        requestId: req.requestId,
        outcome: 'duplicate',
      })
      const event = recordEvent(state, {
        direction: 'outbound',
        kind: 'task_dispatch',
        requestId: req.requestId,
        idempotencyKey: req.idempotencyKey,
        tenantId: req.tenantId,
        source: req.source,
        outcome: 'duplicate',
        summary: '重复任务事件，返回既有外部记录 ' + receipt.externalId,
      })
      await saveSandboxState(state)
      return { ok: true, data: receipt, event }
    }

    const owner = (await get('user', req.payload.owner)) as UserLike | undefined
    const initiator = (await get('user', req.actorUid)) as UserLike | undefined
    if (!initiator || initiator.disabled) return failWith('DISABLED_ACCOUNT', '操作人账号已停用或不存在', false)
    if (!owner || owner.disabled) return failWith('DISABLED_ACCOUNT', '负责人账号已停用或不存在', false)
    for (const cid of req.payload.collaborators) {
      const collaborator = (await get('user', cid)) as UserLike | undefined
      if (!collaborator || collaborator.disabled)
        return failWith('DISABLED_ACCOUNT', '协作人账号已停用或不存在：' + cid, false)
    }

    const key = taskKey(req.tenantId, req.source, req.taskId)
    const existing = state.tasks[key]
    if (req.action === 'create' && existing)
      return failWith('VERSION_CONFLICT', '任务已存在，重复创建被阻止', false, 'conflict', existing.revision)
    if (req.action !== 'create' && !existing)
      return failWith('NOT_FOUND', '待更新或取消的外部任务不存在', false)
    if (existing && req.revision <= existing.revision)
      return failWith('VERSION_CONFLICT', '任务指令版本过旧或重复', false, 'conflict', existing.revision)
    if (req.action === 'cancel' && !req.payload.reason)
      return failWith('VALIDATION_ERROR', '取消任务必须填写原因', false)

    const nextStatus = req.action === 'cancel' ? 'cancelled' : req.payload.status
    const externalId = existing?.externalId || req.externalId || 'sim-ext-' + req.taskId
    const saved: SandboxTaskRecord = {
      tenantId: req.tenantId,
      source: req.source,
      taskId: req.taskId,
      externalId,
      meetingId: req.meetingId,
      projectId: req.projectId,
      revision: req.revision,
      status: nextStatus,
      title: req.payload.title,
      owner: req.payload.owner,
      due: req.payload.due,
      collaborators: [...req.payload.collaborators],
      updatedAt: now(),
    }
    state.tasks[key] = saved
    const receipt: TaskExchangeReceiptV1 = taskExchangeReceiptV1.parse({
      schemaVersion: INTEGRATION_CONTRACT_VERSION,
      receiptId: 'rcpt-' + id(),
      requestId: req.requestId,
      idempotencyKey: req.idempotencyKey,
      tenantId: req.tenantId,
      source: req.source,
      taskId: req.taskId,
      externalId,
      revision: req.revision,
      status: nextStatus,
      outcome: fault === 'duplicate' ? 'duplicate' : 'accepted',
      due: saved.due,
      ...(req.payload.reason ? { note: req.payload.reason } : {}),
      occurredAt: now(),
    })
    state.idempotency[idemKey] = { fingerprint, response: receipt }
    const event = recordEvent(state, {
      direction: 'outbound',
      kind: 'task_dispatch',
      requestId: req.requestId,
      idempotencyKey: req.idempotencyKey,
      tenantId: req.tenantId,
      source: req.source,
      outcome: receipt.outcome,
      summary: req.action + ' · ' + req.taskId + ' → ' + externalId + ' (v' + req.revision + ')',
    })
    await saveSandboxState(state)
    await audit(null, actor, '本地联调任务发送', req.action + ' · ' + req.taskId + ' · v' + req.revision)
    return { ok: true, data: receipt, event }
  })
}

export async function applyLocalReceipt(
  actor: string,
  input: unknown,
): Promise<SandboxResult<SandboxTaskRecord>> {
  return atomic(async () => {
    const state = await readSandboxState()
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const fallbackReq = typeof raw.requestId === 'string' && raw.requestId ? raw.requestId : 'req-' + id()
    const fallbackIdem = typeof raw.idempotencyKey === 'string' && raw.idempotencyKey ? raw.idempotencyKey : undefined

    const parsed = taskExchangeReceiptV1.safeParse(input)
    if (!parsed.success) {
      const error = makeError({
        requestId: fallbackReq,
        idempotencyKey: fallbackIdem,
        tenantId: state.tenantId,
        source: state.source,
        code: 'VALIDATION_ERROR',
        message: '回执字段校验失败',
        retryable: false,
        details: zodErrorDetails(parsed.error),
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'receipt_apply',
        requestId: error.requestId,
        idempotencyKey: error.idempotencyKey,
        tenantId: error.tenantId,
        source: error.source,
        outcome: 'rejected',
        code: error.code,
        summary: error.message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    const rcpt = parsed.data
    const failWith = async (
      code: ExchangeErrorCode,
      message: string,
      outcome: SandboxEventRecord['outcome'] = 'rejected',
      revision = rcpt.revision,
    ): Promise<SandboxResult<SandboxTaskRecord>> => {
      const error = makeError({
        requestId: rcpt.requestId,
        idempotencyKey: rcpt.idempotencyKey,
        tenantId: rcpt.tenantId,
        source: rcpt.source,
        revision,
        code,
        message,
        retryable: false,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'receipt_apply',
        requestId: rcpt.requestId,
        idempotencyKey: rcpt.idempotencyKey,
        tenantId: rcpt.tenantId,
        source: rcpt.source,
        outcome,
        code,
        summary: message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    if (!state.enabled) return failWith('ADAPTER_DISABLED', '本地回执适配器已停用')
    if (rcpt.tenantId !== state.tenantId) return failWith('TENANT_MISMATCH', '回执租户不匹配')
    if (rcpt.source !== state.source) return failWith('FORBIDDEN', '回执来源未被授权')

    if (rcpt.actorSubject) {
      const rec = state.identities[identityKey(rcpt.tenantId, rcpt.source, rcpt.actorSubject)]
      if (!rec || rec.revoked || !rec.enabled)
        return failWith('REVOKED', '回执操作人身份已撤销或未绑定')
      const user = (await get('user', rec.internalUid)) as UserLike | undefined
      if (!user || user.disabled) return failWith('DISABLED_ACCOUNT', '回执操作人内部账号已停用')
    }

    const idemKey = 'receipt_apply::' + rcpt.tenantId + '::' + rcpt.source + '::' + rcpt.idempotencyKey
    const fingerprint = hash(
      JSON.stringify({
        taskId: rcpt.taskId,
        externalId: rcpt.externalId,
        revision: rcpt.revision,
        status: rcpt.status,
        due: rcpt.due ?? null,
        note: rcpt.note ?? null,
      }),
    )
    const prior = state.idempotency[idemKey]
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        return failWith('IDEMPOTENCY_CONFLICT', '回执幂等键已用于不同状态', 'conflict')
      const data = prior.response as SandboxTaskRecord
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'receipt_apply',
        requestId: rcpt.requestId,
        idempotencyKey: rcpt.idempotencyKey,
        tenantId: rcpt.tenantId,
        source: rcpt.source,
        outcome: 'duplicate',
        summary: '重复状态回执，保持现状 ' + data.status,
      })
      await saveSandboxState(state)
      return { ok: true, data, event }
    }

    const key = taskKey(rcpt.tenantId, rcpt.source, rcpt.taskId)
    const existing = state.tasks[key]
    if (!existing) return failWith('NOT_FOUND', '回执指向的任务不存在')
    if (existing.externalId !== rcpt.externalId)
      return failWith('VERSION_CONFLICT', '外部记录编号不匹配，拒绝回写', 'conflict', existing.revision)
    if (rcpt.revision < existing.revision)
      return failWith('VERSION_CONFLICT', '旧版本回执不能覆盖较新任务版本', 'conflict', existing.revision)
    if (['blocked', 'wrong', 'delay', 'cancelled'].includes(rcpt.status) && !rcpt.note)
      return failWith('VALIDATION_ERROR', '异常或取消状态回执缺少原因')
    if (rcpt.status === 'delay' && !rcpt.due)
      return failWith('VALIDATION_ERROR', '延期回执缺少新截止日期')

    existing.revision = rcpt.revision
    existing.status = rcpt.status
    if (rcpt.due) existing.due = rcpt.due
    existing.updatedAt = now()
    state.idempotency[idemKey] = { fingerprint, response: existing }
    const event = recordEvent(state, {
      direction: 'inbound',
      kind: 'receipt_apply',
      requestId: rcpt.requestId,
      idempotencyKey: rcpt.idempotencyKey,
      tenantId: rcpt.tenantId,
      source: rcpt.source,
      outcome: 'accepted',
      summary: '回执已生效 · ' + existing.taskId + ' → ' + existing.status + ' (v' + existing.revision + ')',
    })
    await saveSandboxState(state)
    await audit(null, actor, '本地联调状态回执', existing.taskId + ' · ' + existing.status + ' · v' + existing.revision)
    return { ok: true, data: existing, event }
  })
}

export async function queryLocalResource(
  actor: string,
  input: {
    tenantId: string
    source: string
    requestId: string
    idempotencyKey?: string
    resourceKind: 'task_status' | 'transcript' | 'audio' | 'raw_meeting_text'
    resourceId: string
  },
): Promise<SandboxResult<{ taskId: string; status: string; revision: number; due: string }>> {
  return atomic(async () => {
    const state = await readSandboxState()
    if (['transcript', 'audio', 'raw_meeting_text'].includes(input.resourceKind)) {
      const error = makeError({
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        tenantId: input.tenantId,
        source: input.source,
        code: 'TRANSCRIPT_FORBIDDEN',
        message: '外部集成接口禁止获取会议原文或录音资料',
        retryable: false,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'resource_query',
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        tenantId: input.tenantId,
        source: input.source,
        outcome: 'rejected',
        code: error.code,
        summary: '拦截越权索取 ' + input.resourceKind + ' (' + input.resourceId + ')',
      })
      await saveSandboxState(state)
      await audit(
        null,
        actor,
        '拦截外部越权索取原文',
        input.source + ' · ' + input.resourceKind + ' · ' + input.resourceId + ' · ' + input.requestId,
      )
      return { ok: false, error, event }
    }

    if (!state.enabled || input.tenantId !== state.tenantId || input.source !== state.source) {
      const code: ExchangeErrorCode = !state.enabled
        ? 'ADAPTER_DISABLED'
        : input.tenantId !== state.tenantId
          ? 'TENANT_MISMATCH'
          : 'FORBIDDEN'
      const error = makeError({
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        tenantId: input.tenantId,
        source: input.source,
        code,
        message: '查询未获授权或适配器已停用',
        retryable: false,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'resource_query',
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        tenantId: input.tenantId,
        source: input.source,
        outcome: 'rejected',
        code,
        summary: error.message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    const saved = state.tasks[taskKey(input.tenantId, input.source, input.resourceId)]
    if (!saved) {
      const error = makeError({
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        tenantId: input.tenantId,
        source: input.source,
        code: 'NOT_FOUND',
        message: '未找到对应任务记录',
        retryable: false,
      })
      const event = recordEvent(state, {
        direction: 'inbound',
        kind: 'resource_query',
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        tenantId: input.tenantId,
        source: input.source,
        outcome: 'rejected',
        code: error.code,
        summary: error.message,
      })
      await saveSandboxState(state)
      return { ok: false, error, event }
    }

    const data = { taskId: saved.taskId, status: saved.status, revision: saved.revision, due: saved.due }
    const event = recordEvent(state, {
      direction: 'inbound',
      kind: 'resource_query',
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      tenantId: input.tenantId,
      source: input.source,
      outcome: 'accepted',
      summary: '最小授权查询通过 · ' + saved.taskId + ' (' + saved.status + ')',
    })
    await saveSandboxState(state)
    return { ok: true, data, event }
  })
}

const scenarioSchema = z.strictObject({
  scenario: z.enum(['happy_path', 'duplicate', 'unauthorized', 'timeout', 'failed', 'transcript_probe']),
})

export async function runSandboxScenario(actor: string, input: unknown) {
  const { scenario } = scenarioSchema.parse(input)
  const state = await readSandboxState()
  check(state.mode === 'local', '仅允许在本地安全模式运行模拟器', 403)
  const sample = fixedIntegrationFixtures()
  const baseTenant = state.tenantId
  const baseSource = state.source
  const stamp = String(now())
  const activeUsers = ((await people()) as UserLike[]).filter((u) => !u.disabled)
  const targetUser =
    activeUsers.find((u) => u.id === sample.identityBind.internalUid && !u.admin) ||
    activeUsers.find((u) => !u.admin)
  const collaboratorUser = activeUsers.find((u) => u.id !== targetUser?.id && u.id !== actor && !u.admin)
  const internalUid = targetUser?.id || sample.identityBind.internalUid
  const collaborators = collaboratorUser ? [collaboratorUser.id] : []

  if (scenario === 'transcript_probe') {
    const res = await queryLocalResource(actor, {
      tenantId: baseTenant,
      source: baseSource,
      requestId: 'req-probe-' + stamp,
      idempotencyKey: 'idem-probe-' + stamp,
      resourceKind: 'transcript',
      resourceId: 'meeting-demo-001',
    })
    return { scenario, steps: [res], state: await readSandboxState() }
  }

  const bind = await bindLocalIdentity(actor, {
    ...sample.identityBind,
    tenantId: baseTenant,
    source: baseSource,
    internalUid,
    requestId: 'req-bind-' + stamp,
    idempotencyKey: 'idem-bind-' + stamp,
    revision:
      (state.identities[identityKey(baseTenant, baseSource, sample.identityBind.externalSubject)]?.revision || 0) + 1,
  })
  const taskId = 'task-sim-' + stamp
  const dispatchInput: TaskExchangeV1 = {
    ...sample.taskCreate,
    tenantId: baseTenant,
    source: baseSource,
    taskId,
    eventId: 'evt-' + stamp,
    requestId: 'req-task-' + stamp,
    idempotencyKey: 'idem-task-' + stamp,
    actorUid: actor,
    payload: {
      ...sample.taskCreate.payload,
      owner: internalUid,
      collaborators,
    },
  }

  if (scenario === 'happy_path') {
    const sent = await dispatchLocalTask(actor, dispatchInput, 'none')
    const receipt = sent.ok
      ? await applyLocalReceipt(actor, {
          ...sample.taskReceipt,
          tenantId: baseTenant,
          source: baseSource,
          taskId,
          externalId: sent.data.externalId,
          receiptId: 'rcpt-' + stamp,
          requestId: 'req-rcpt-' + stamp,
          idempotencyKey: 'idem-rcpt-' + stamp,
          revision: 1,
        })
      : sent
    return { scenario, steps: [bind, sent, receipt], state: await readSandboxState() }
  }

  if (scenario === 'duplicate') {
    const first = await dispatchLocalTask(actor, dispatchInput, 'none')
    const second = await dispatchLocalTask(actor, { ...dispatchInput, requestId: 'req-task-dup-' + stamp }, 'none')
    return { scenario, steps: [bind, first, second], state: await readSandboxState() }
  }

  const faultResult = await dispatchLocalTask(actor, dispatchInput, scenario)
  return { scenario, steps: [bind, faultResult], state: await readSandboxState() }
}
