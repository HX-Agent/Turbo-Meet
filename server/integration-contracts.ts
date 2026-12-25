import { z } from 'zod'
import { taskCommand, taskReceipt } from './task-port.ts'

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
const ref = text(160)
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
}

export function contractSchemas() {
  return Object.fromEntries(
    Object.entries(ports).map(([name, shape]) => [name, z.toJSONSchema(shape, { io: 'input' })]),
  )
}
