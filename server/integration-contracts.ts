import { z } from 'zod'
import { taskCommand, taskReceipt } from './task-port.ts'

export const INTEGRATION_CONTRACT_VERSION = '1.0' as const

// A source is a stable, tenant-specific alias. It is never interpreted as a URL,
// executable adapter, OAuth issuer, or credential. All network transports are opt-in.
const alias = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}_.-]{1,48}$/u)
const optional = alias.or(z.literal('')).default('')
const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^\p{C}]+$/u)
const uid = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const identifier = z.string().min(1).max(120)
const ref = text(160)
const timestampMs = z.number().int().positive()
const schemaVersionV1 = z.literal(INTEGRATION_CONTRACT_VERSION)

export const taskExchangeStatus = z.enum([
  'pending',
  'doing',
  'blocked',
  'done',
  'delay',
  'wrong',
  'cancelled',
])

export const taskExchangeAction = z.enum(['create', 'update', 'cancel'])

export const taskExchangeOutcome = z.enum([
  'accepted',
  'duplicate',
  'rejected',
  'conflict',
  'timeout',
  'failed',
])

export const exchangeErrorCode = z.enum([
  'UNAUTHORIZED',
  'FORBIDDEN',
  'TENANT_MISMATCH',
  'REVOKED',
  'DISABLED_ACCOUNT',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'TIMEOUT',
  'ADAPTER_DISABLED',
  'TRANSCRIPT_FORBIDDEN',
])

export const sourcePlan = z.strictObject({
  login: optional,
  people: optional,
  organization: optional,
  positions: optional,
  tasks: optional,
  messages: optional,
  reports: optional,
  business: z.array(alias).max(20).default([]),
})
export const version = z.number().int().nonnegative()
const department = z.strictObject({ id: ref, name: text(60), parent: ref.nullable().default(null) })
const person = z.strictObject({
  subject: ref,
  uid,
  create: z.boolean().default(false),
  name: text(40).optional(),
  enabled: z.boolean().optional(),
  departmentId: ref.nullable().optional(),
  position: text(80).nullable().optional(),
})
export const directoryBatch = z.strictObject({
  source: alias,
  revision: version,
  sequence: version.positive(),
  departments: z.array(department).max(500).default([]),
  members: z.array(person).max(500).default([]),
})

// F-406 versioned v1 exchange contracts. Every contract carries stable IDs,
// source, schemaVersion + revision, and tenantId scope.
export const identityMappingV1 = z.strictObject({
  schemaVersion: schemaVersionV1,
  requestId: ref,
  idempotencyKey: ref,
  tenantId: alias,
  source: alias,
  externalSubject: ref,
  internalUid: uid,
  departmentId: ref.nullable().optional(),
  enabled: z.boolean().default(true),
  revision: version.positive(),
  expiresAt: timestampMs.optional(),
  occurredAt: timestampMs,
})

export const taskExchangePayloadV1 = z.strictObject({
  title: text(500),
  owner: uid,
  due: z.iso.date(),
  collaborators: z.array(uid).max(200).default([]),
  status: taskExchangeStatus.default('pending'),
  reason: text(600).optional(),
})

export const taskExchangeV1 = z.strictObject({
  schemaVersion: schemaVersionV1,
  eventId: ref,
  requestId: ref,
  idempotencyKey: ref,
  tenantId: alias,
  source: alias,
  action: taskExchangeAction,
  taskId: identifier,
  externalId: ref.optional(),
  meetingId: identifier,
  projectId: identifier,
  revision: version.positive(),
  actorUid: uid,
  occurredAt: timestampMs,
  payload: taskExchangePayloadV1,
})

export const taskExchangeReceiptV1 = z.strictObject({
  schemaVersion: schemaVersionV1,
  receiptId: ref,
  requestId: ref,
  idempotencyKey: ref,
  tenantId: alias,
  source: alias,
  taskId: identifier,
  externalId: ref,
  revision: version.positive(),
  status: taskExchangeStatus,
  outcome: taskExchangeOutcome,
  due: z.iso.date().optional(),
  note: text(600).optional(),
  url: z.string().max(2048).optional(),
  actorSubject: ref.optional(),
  occurredAt: timestampMs,
})

export const exchangeErrorDetailV1 = z.strictObject({
  path: z.string().max(120),
  issue: z.string().max(300),
})

export const exchangeErrorV1 = z.strictObject({
  schemaVersion: schemaVersionV1,
  requestId: ref,
  idempotencyKey: ref.optional(),
  tenantId: alias,
  source: alias,
  revision: version,
  code: exchangeErrorCode,
  message: text(400),
  retryable: z.boolean(),
  details: z.array(exchangeErrorDetailV1).max(50).default([]),
  occurredAt: timestampMs,
})

export type IdentityMappingV1 = z.output<typeof identityMappingV1>
export type TaskExchangeV1 = z.output<typeof taskExchangeV1>
export type TaskExchangeReceiptV1 = z.output<typeof taskExchangeReceiptV1>
export type ExchangeErrorV1 = z.output<typeof exchangeErrorV1>
export type ExchangeErrorCode = z.output<typeof exchangeErrorCode>
export type TaskExchangeStatus = z.output<typeof taskExchangeStatus>
export type TaskExchangeAction = z.output<typeof taskExchangeAction>

// These are *internal* ports for verified adapters, not public authentication
// endpoints. A vendor assertion alone is never enough to create a session.
export const ports = {
  sourcePlan,
  directoryBatch,
  taskCommand,
  taskReceipt,
  verifiedIdentity: z.strictObject({ source: alias, subject: ref }),
  message: z.strictObject({
    source: alias,
    eventId: ref,
    recipient: ref,
    kind: z.enum(['invitation', 'task', 'report']),
    resourceId: ref,
  }),
  businessRef: z.strictObject({
    source: alias,
    kind: text(64),
    externalId: ref,
    projectId: text(120),
    meetingId: ref.optional(),
  }),
  identityMappingV1,
  taskExchangeV1,
  taskExchangeReceiptV1,
  exchangeErrorV1,
}

export function contractSchemas() {
  return Object.fromEntries(
    Object.entries(ports).map(([name, shape]) => [name, z.toJSONSchema(shape, { io: 'input' })]),
  )
}
