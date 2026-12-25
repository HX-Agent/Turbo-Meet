// Public API only. This module also runs in the browser, with no server configuration.
import { z } from 'zod'

export const modelKind = z.enum(['llm', 'asr'])
const minutes = z.literal([3, 5, 10, 15])
const ref = z.string().regex(/^[a-f0-9]{64}$/)
const selection = z.union([z.literal(''), ref])
export const policySchema = z.strictObject({
  revision: z.int().nonnegative(),
  llm: selection,
  asr: selection,
  minutes,
})
export const probeSchema = z.strictObject({ kind: modelKind, ref })
const connection = z.strictObject({
  id: z.string(),
  model: z.string(),
  label: z.string(),
  kind: modelKind,
  ref,
})
// pg returns bigint and numeric as strings. Keep missing usage distinct from zero.
const count = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.int().nonnegative())
const average = z
  .union([z.number(), z.string().regex(/^\d+(\.\d+)?$/)])
  .transform(Number)
  .pipe(z.number().nonnegative())
const usage = z.strictObject({
  kind: modelKind,
  model: z.string(),
  calls: count,
  failures: count,
  average,
  inputs: count.nullable(),
  outputs: count.nullable(),
  metered: count,
  audio: count.nullable(),
  cost: count.nullable(),
  priced: count,
})
const call = z.strictObject({
  at_ms: count.pipe(z.number().max(8640000000000000 - 28800000)),
  model: z.string(),
  operation: z.string(),
  outcome: z.string(),
  elapsed_ms: count,
})
export const dashboardSchema = z.strictObject({
  policy: policySchema,
  options: z.strictObject({
    minutes,
    llm: connection.optional(),
    asr: connection.optional(),
    local: z.boolean(),
    localASR: z.boolean(),
  }),
  profiles: z.array(connection),
  stats: z.array(usage),
  recent: z.array(call),
})
export type Dashboard = z.output<typeof dashboardSchema>
export type Policy = z.output<typeof policySchema>
export type ModelKind = z.output<typeof modelKind>
