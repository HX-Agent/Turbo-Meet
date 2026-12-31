type Dict = Record<string, any>

export type DraftSource = {
  summary?: string
  items?: Dict[]
  structuredSummary?: Dict
  taskChanges?: Dict[]
  taskChangeSuggestions?: Dict[]
  rows?: Array<{ id: string }>
  rev?: number
}

export type MergedDraft = {
  summary: string
  items: Dict[]
  structuredSummary: Dict
  taskChanges: Dict[]
  rev: number
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function mergeFields(base: Dict | undefined, local: Dict | undefined, latest: Dict | undefined): Dict {
  const out: Dict = {}
  const keys = new Set<string>([
    ...Object.keys(latest || {}),
    ...Object.keys(local || {}),
    ...Object.keys(base || {}),
  ])
  for (const key of keys) {
    const lv = local?.[key]
    const bv = base?.[key]
    const nv = latest?.[key]
    if (!same(lv, bv)) out[key] = lv
    else if (nv !== undefined) out[key] = nv
    else if (lv !== undefined) out[key] = lv
  }
  return out
}

function mergeById(
  baseArr: Dict[] | undefined,
  localArr: Dict[] | undefined,
  latestArr: Dict[] | undefined,
  keyOf: (entry: Dict) => string,
): Dict[] {
  const base = new Map((baseArr || []).map((entry) => [keyOf(entry), entry]))
  const local = new Map((localArr || []).map((entry) => [keyOf(entry), entry]))
  const seen = new Set<string>()
  const out: Dict[] = []
  for (const entry of latestArr || []) {
    const key = keyOf(entry)
    seen.add(key)
    const b = base.get(key)
    const l = local.get(key)
    if (!l) {
      // Missing locally: drop only when the user removed an entry that existed in the base.
      if (!b) out.push(entry)
      continue
    }
    out.push(b ? mergeFields(b, l, entry) : { ...entry, ...l })
  }
  for (const entry of localArr || []) {
    const key = keyOf(entry)
    if (seen.has(key)) continue
    const b = base.get(key)
    if (!b || !same(entry, b)) out.push(entry)
  }
  return out
}

function refsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function mergeDraftOntoLatest(base: DraftSource, local: DraftSource, latest: DraftSource): MergedDraft {
  const baseDraft = {
    summary: base.summary || '',
    items: base.items || [],
    structuredSummary: base.structuredSummary || {},
    taskChanges: base.taskChanges || base.taskChangeSuggestions || [],
  }
  const localDraft = {
    summary: local.summary || '',
    items: local.items || [],
    structuredSummary: local.structuredSummary || {},
    taskChanges: local.taskChanges || [],
  }
  const latestDraft = {
    summary: latest.summary || '',
    items: latest.items || [],
    structuredSummary: latest.structuredSummary || {},
    taskChanges: latest.taskChangeSuggestions || latest.taskChanges || [],
  }
  const rev = latest.rev || 0
  const summary = same(localDraft.summary, baseDraft.summary) ? latestDraft.summary : localDraft.summary

  const baseSS = baseDraft.structuredSummary
  const localSS = localDraft.structuredSummary
  const latestSS = latestDraft.structuredSummary
  const purpose = mergeFields(baseSS.purpose, localSS.purpose, latestSS.purpose)
  const structuredSummary: Dict = {
    version: 1,
    purpose: { id: 'purpose', text: '', refs: [], ...purpose },
    problems: mergeById(baseSS.problems, localSS.problems, latestSS.problems, (x) => String(x.id || '')),
    results: mergeById(baseSS.results, localSS.results, latestSS.results, (x) => String(x.id || '')),
    unresolved: mergeById(baseSS.unresolved, localSS.unresolved, latestSS.unresolved, (x) => String(x.id || '')),
    source: {
      ...(latestSS.source || baseSS.source || {}),
      revision: rev,
      generatedAt: latestSS.source?.generatedAt || baseSS.source?.generatedAt || Date.now(),
    },
  }

  const taskChanges = mergeById(
    baseDraft.taskChanges,
    localDraft.taskChanges,
    latestDraft.taskChanges,
    (x) => String(x.taskId || '') + '|' + String(x.action || ''),
  )

  const rowIds = Array.isArray(latest.rows) ? new Set(latest.rows.map((row) => row.id)) : null
  const keepRefs = (value: unknown) => {
    const list = refsOf(value)
    return rowIds ? list.filter((id) => rowIds.has(id)) : list
  }

  const items = mergeById(
    baseDraft.items,
    localDraft.items,
    latestDraft.items,
    (x) => String(x.id || ''),
  ).map((item) => ({ ...item, refs: keepRefs(item.refs) }))

  const sections = ['problems', 'results', 'unresolved'] as const
  for (const section of sections) {
    structuredSummary[section] = structuredSummary[section].map((entry: Dict) => ({
      ...entry,
      refs: keepRefs(entry.refs),
    }))
  }
  structuredSummary.purpose = { ...structuredSummary.purpose, refs: keepRefs(structuredSummary.purpose.refs) }

  return { summary, items, structuredSummary, taskChanges, rev }
}
