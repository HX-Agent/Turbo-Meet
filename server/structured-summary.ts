import { z } from 'zod'

const refs = z.array(z.string().trim().min(1).max(120)).max(200)
const field = z.strictObject({ id: z.string().trim().min(1).max(120), text: z.string().trim().max(2000), refs })
const status = z.enum(['resolved', 'partial', 'pending', 'insufficient'])

export const structuredSummarySchema = z.strictObject({
  version: z.literal(1),
  purpose: field,
  problems: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(120),
        title: z.string().trim().min(1).max(500),
        status,
        handling: z.string().trim().max(1000),
        result: z.string().trim().max(1000),
        refs,
      }),
    )
    .max(100),
  results: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(120),
        kind: z.enum(['decision', 'fact', 'viewpoint']),
        title: z.string().trim().min(1).max(500),
        status,
        reason: z.string().trim().max(1000),
        refs,
        confirmed: z.boolean(),
      }),
    )
    .max(100),
  unresolved: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(120),
        title: z.string().trim().min(1).max(500),
        status: z.enum(['pending', 'insufficient']),
        refs,
        owner: z.string().trim().max(120),
        due: z.string().trim().max(10),
      }),
    )
    .max(100),
  source: z.strictObject({
    revision: z.number().int().nonnegative(),
    generatedAt: z.number().int().nonnegative(),
    engine: z.string().trim().max(120),
  }),
})

export type StructuredSummary = z.output<typeof structuredSummarySchema>
type SummaryItem = {
  id: string
  kind: 'decision' | 'task' | 'question' | 'fact' | 'purpose' | 'topic' | 'viewpoint'
  title: string
  reason?: string
  refs?: string[]
  owner?: string
  due?: string
  state?: 'include' | 'hold' | 'omit'
  confirmation?: unknown
}

export function emptyStructuredSummary(revision = 0, generatedAt = 0, engine = '未生成'): StructuredSummary {
  return {
    version: 1,
    purpose: { id: 'purpose', text: '', refs: [] },
    problems: [],
    results: [],
    unresolved: [],
    source: { revision, generatedAt, engine },
  }
}

export function buildStructuredSummary(
  summary: string,
  items: SummaryItem[],
  revision: number,
  generatedAt: number,
  engine: string,
): StructuredSummary {
  const purpose = items.find((item) => item.kind === 'purpose' && item.state !== 'omit')
  const problems = items
    .filter((item) => ['question', 'topic'].includes(item.kind) && item.state !== 'omit')
    .map((item) => ({
      id: item.id,
      title: item.title,
      status: item.kind === 'topic' ? ('insufficient' as const) : ('pending' as const),
      handling: item.reason || '',
      result: '',
      refs: item.refs || [],
    }))
  const results = items
    .filter((item) => ['decision', 'fact', 'viewpoint'].includes(item.kind) && item.state !== 'omit')
    .map((item) => ({
      id: item.id,
      kind: item.kind as 'decision' | 'fact' | 'viewpoint',
      title: item.title,
      status: item.kind === 'decision' && item.confirmation ? ('resolved' as const) : ('pending' as const),
      reason: item.reason || '',
      refs: item.refs || [],
      confirmed: Boolean(item.confirmation),
    }))
  const unresolved = items
    .filter((item) => ['question', 'task'].includes(item.kind) && item.state !== 'omit')
    .map((item) => ({
      id: item.id,
      title: item.title,
      status: item.refs?.length ? ('pending' as const) : ('insufficient' as const),
      refs: item.refs || [],
      owner: item.owner || '',
      due: item.due || '',
    }))
  const result = {
    version: 1 as const,
    purpose: { id: 'purpose', text: purpose?.title || summary.slice(0, 2000), refs: purpose?.refs || [] },
    problems,
    results,
    unresolved,
    source: { revision, generatedAt, engine },
  }
  return structuredSummarySchema.parse(result)
}

export function readStructuredSummary(value: unknown, fallback: StructuredSummary): StructuredSummary {
  const parsed = structuredSummarySchema.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

export function validateStructuredEvidence(summary: StructuredSummary, rowIds: Set<string>, publish: boolean) {
  const all = [summary.purpose, ...summary.problems, ...summary.results, ...summary.unresolved]
  for (const entry of all) {
    for (const ref of entry.refs)
      if (!rowIds.has(ref)) throw Object.assign(Error('结构化摘要引用的原文不存在'), { status: 400 })
    if (publish && entry.refs.length === 0 && ('title' in entry || entry.text.trim())) {
      const status = 'status' in entry ? entry.status : 'insufficient'
      if (status !== 'insufficient')
        throw Object.assign(Error('已发布摘要字段必须关联原文或标记信息不足'), { status: 400 })
    }
  }
}
