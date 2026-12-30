import { randomUUID } from 'node:crypto'
import { summarize, type Member, type Row, type Draft } from './agent-model.ts'
import { cfg } from './config.ts'
import { measured } from './models.ts'
import { speakerEvidence, type MeetingSource } from './speaker-review.ts'
type User = Member & { disabled?: boolean }
type TranscriptRow = Row & { source?: string; track?: string }
type ItemKind = Draft['items'][number]['kind']
type CandidateItem = {
  kind: ItemKind
  title: string
  reason?: string
  owner?: string | null
  due?: string | null
  refs: string[]
  state?: 'include' | 'hold' | 'omit'
}
export type NormalizedItem = {
  id: string
  kind: ItemKind
  title: string
  reason: string
  refs: string[]
  owner: string
  due: string
  candidates: string[]
  target: string
  collaborators: string[]
  state: 'include' | 'hold' | 'omit'
}
type PreviousTask = { id: string; title: string }
type AnalysisMeeting = Pick<MeetingSource, 'media' | 'speakerReview'> & {
  started?: string | number
  start?: string | number
  useAI: boolean
  aiLocal?: boolean
  status?: string
  modelPlan?: { text?: { ref?: string; model?: string } | null }
}
const lastMatching = <T>(values: T[], predicate: (value: T) => boolean) => {
  for (let i = values.length - 1; i >= 0; i--) if (predicate(values[i])) return values[i]
  return undefined
}
export const day = (t: string | number = Date.now()) =>
  new Date(Number(t) + 8 * 3600000).toISOString().slice(0, 10)
export const plus = (date: string, n: number) => new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10)
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && plus(s, 0) === s
export function due(text: string, date: string): string {
  const full = text.match(/(?:(20\d\d)[-年/.])?(\d{1,2})[-月/.](\d{1,2})日?/)
  if (full) {
    const d = [full[1] || date.slice(0, 4), ...full.slice(2).map((x) => x.padStart(2, '0'))].join('-')
    return isDate(d) ? d : ''
  }
  if (/大后天/.test(text)) return plus(date, 3)
  if (/后天/.test(text)) return plus(date, 2)
  if (/明天|明早|明晚|明日/.test(text)) return plus(date, 1)
  if (/今天|今日|今晚|今早/.test(text)) return date
  const w = text.match(/(下下|下|本|这)?(?:周|星期)([一二三四五六日天])/)
  if (w) {
    const offset = '一二三四五六日'.indexOf(w[2].replace('天', '日')) - ((new Date(date).getUTCDay() + 6) % 7)
    return plus(date, offset + (w[1] === '下下' ? 14 : w[1] === '下' || (!w[1] && offset < 0) ? 7 : 0))
  }
  return ''
}
export function parseText(text: string): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let at = null,
    who = ''
  for (let line of text.split(/\r?\n/)) {
    line = line.trim()
    if (!line || /^(?:WEBVTT|\d+)$/.test(line)) continue
    const mt = line.match(/^[\[【(]?((?:\d{1,3}:)?\d{1,2}:\d{2})(?:[.,]\d{1,3})?[\]】)]?\s*/)
    if (mt) {
      at = mt[1].split(':').reduce((a, b) => a * 60 + Number(b), 0)
      line = line.slice(mt[0].length)
      if (line.startsWith('-->')) continue
    }
    const speaker = line.match(/^([^，。；：:\n]{1,20})[：:]\s*/)
    if (
      speaker &&
      !/^(事实|数据|决定|决策|结论|任务|行动项|待办|待确认|未决|问题|风险|原因|议题|目的|观点|建议|会议目的|会议议题)$/.test(
        speaker[1],
      )
    ) {
      who = speaker[1]
      line = line.slice(speaker[0].length)
    }
    if (line) rows.push({ id: randomUUID(), at, speaker: who, text: line, source: 'text' })
    at = null
    who = ''
  }
  return rows
}
const terms = (u: User): string[] => [u.name, ...(u.aliases || [])].map((s) => s.trim()).filter(Boolean)
function owners(text: string, users: User[]): string[] {
  const hits = users
    .flatMap((u) => terms(u).map((name) => ({ index: text.indexOf(name), name, u })))
    .filter((h) => h.index >= 0)
    .sort((a, b) => a.index - b.index || b.name.length - a.name.length)
  if (!hits.length) return []
  return [...new Set(hits.filter((h) => h.index === hits[0].index && h.name === hits[0].name).map((h) => h.u.id))]
}
const datePhrase =
  /(?:在|于)?(?:(?:20\d\d[-年/.])?\d{1,2}[-月/.]\d{1,2}日?|(?:下下|下|本|这)?(?:星期|周)[一二三四五六日天]|今天|明天|大后天|后天|今日|明日|今晚|明早|明晚)(?:上午|下午|晚上|中午)?(?:之?前)?/
const taskLabel = /^(?:行动项|任务|待办)[：:]\s*/
const assigns = /^(?:(?:不对[，,]?)?(?:改由|改成|改为|改到|换成|还是由|改)|安排|指定|请|由|让)\s*/
const action =
  /^(?:负责|提交|完成|交(?:付|初稿|报告|\S)|写|撰写|跟(?:进|客户)|催|落实|提供|发送|发给|整理|对接|联系|牵头|推进|给出|发出|准备|更新|补齐|发布|处理|检查|核对|修复|分析|制作|设计|审核|调查|汇报|协调|确认|记录|测试|编写)/

function namedAssignment(clause: string, users: User[]) {
  const names = users.flatMap(terms).sort((a, b) => b.length - a.length)
  let statement = clause.trim().replace(taskLabel, '')
  const speaker = names.find((name) => statement.startsWith(name) && assigns.test(statement.slice(name.length)))
  if (speaker) statement = statement.slice(speaker.length)
  const delegated = assigns.test(statement)
  statement = statement.replace(assigns, '')
  const name = names.find((n) => statement.startsWith(n))
  if (!name) return
  const work = statement.slice(name.length).trim().replace(datePhrase, '').replace(/^[：:\s]*(?:来|要)?\s*/, '')
  if (!action.test(work) && !(delegated && /^交$/.test(work))) return
  const ids = users.filter((u) => terms(u).includes(name))
  return {
    title: work.replace(/^(?:负责|牵头)\s*/, '') || work,
    uid: ids.length === 1 && !ids[0].disabled ? ids[0].id : '',
  }
}

function clauses(text: string, users: User[]) {
  return text.split(/[。；;\n]+/).flatMap((sentence) => {
    const parts: string[] = []
    const tokens = sentence.split(/([，,、])/)
    for (let i = 0; i < tokens.length; i += 2) {
      const part = tokens[i].trim()
      const separator = tokens[i - 1] || ''
      if (!part) continue
      const assigned = namedAssignment(part, users)
      if (
        !parts.length ||
        (separator === '、'
          ? assigned && namedAssignment(parts[parts.length - 1], users)
          : assigned || /^(?:我来|我会|需要|待办|任务|行动项|待确认|问题)/.test(part))
      )
        parts.push(part)
      else parts[parts.length - 1] += separator + part
    }
    return parts
  })
}
const key = (t: string) => t.replace(/[\p{P}\s]|安排|提交|完成|负责|提供|交付|确认|跟进|推进/gu, '')
export function similar(a: string, b: string): boolean {
  const x = key(a),
    y = key(b)
  if (Math.min(x.length, y.length) < 2) return false
  if (x.includes(y) || y.includes(x)) return true
  const grams = (s: string) => new Set([...s].slice(1).map((_, i) => s.slice(i, i + 2)))
  const A = grams(x),
    B = grams(y)
  return [...A].filter((g) => B.has(g)).length / Math.max(A.size, B.size) >= 0.5
}
// A proposal, open question or reported intention is never a confirmed act.
const uncertain =
  /暂不决定|推迟决定|尚无结论|无结论|未定|没定|暂未定|尚未定|尚无定论|先不决定|[?？]|(?:尚未|还未|暂未|未能|没(?:有)?|未|不(?:能|做|作)?|并非|无法)(?:正式|最终|作出|做出|形成|达成|作|做|下|能|有){0,3}(?:决定|决策|定论|结论|拍板|同意|通过|确定)|是否|能否|待(?:定|确认|讨论|决策)|还需讨论|再(?:做|作)?决定|再讨论|取决于|如果|假如|据说|听说|建议|提议|拟决定|打算|考虑一下/

/** Identify an assignee from the task's own clause. Speaker and microphone identities are excluded. */
export function namedTaskOwner(
  title: string,
  text: string,
  users: User[],
  tracks: Array<{ uid?: string; speaker?: string }> = [],
): string {
  const evidence = clauses(text, users)
    .filter((clause) => !uncertain.test(clause))
    .map((clause) => namedAssignment(clause, users))
    .filter((a) => a !== undefined)
  const exact = evidence.filter((a) => a.title === title)
  const matches = exact.length ? exact : evidence.filter((a) => similar(a.title, title))
  const ids = new Set(matches.map((a) => a.uid))
  if (ids.size !== 1) return ''
  const owner = users.find((u) => u.id === matches[0].uid)
  if (!owner || tracks.some((t) => t.uid ? t.uid === owner.id : !!t.speaker && terms(owner).includes(t.speaker)))
    return ''
  return owner.id
}
export function normalize(
  items: CandidateItem[],
  rows: TranscriptRow[],
  users: User[],
  previous: PreviousTask[],
  speaker?: ReturnType<typeof speakerEvidence>,
): NormalizedItem[] {
  const result: NormalizedItem[] = []
  for (const item of items) {
    const refs = rows.filter((r) => item.refs.includes(r.id))
    if (!refs.length || !item.title.trim()) continue
    const text = refs[refs.length - 1].text
    const kind =
      item.kind === 'decision' && (uncertain.test(item.title) || uncertain.test(text.split(/[，。；]/, 1)[0]))
        ? 'question'
        : item.kind
    const ids = owners(text, users)
    const owner = refs.some((r) => speaker?.needsNamedOwner(r.id))
      ? namedTaskOwner(item.title, text, users, refs.flatMap((r) => speaker?.deviceTracks(r.id) || []))
      : ids.length === 1 && (!item.owner || ids[0] === item.owner) && !users.find((u) => u.id === ids[0])?.disabled
        ? ids[0]
        : ''
    const matches =
      item.kind === 'task' ? previous.filter((t) => similar(t.title, item.title) || text.includes(t.id)) : []
    result.push({
      id: randomUUID(),
      kind,
      title: item.title.slice(0, 500),
      reason: (item.reason || '').slice(0, 1000),
      refs: refs.map((s) => s.id),
      owner: item.kind === 'task' ? owner : '',
      due: item.kind === 'task' && isDate(item.due || '') ? item.due || '' : '',
      candidates: matches.map((t) => t.id),
      target: '',
      collaborators: [],
      state: item.state || 'include',
    })
  }
  return result
}
export function rules(
  rows: TranscriptRow[],
  date: string,
  users: User[],
  previous: PreviousTask[] = [],
  speaker?: ReturnType<typeof speakerEvidence>,
) {
  const items: CandidateItem[] = []
  for (const row of rows) {
    const guarded = speaker?.needsNamedOwner(row.id)
    const sentences = row.text.split(/[。；;\n]/).map((s) => s.trim()).filter(Boolean)
    for (const s of guarded ? sentences.flatMap((sentence) => clauses(sentence, users)) : sentences) {
      const add = (kind: ItemKind, title: string, reason = '', extra: Partial<CandidateItem> = {}) =>
        items.push({ kind, title: title.trim(), reason, refs: [row.id], ...extra })
      if (/再讨论|再(?:做|作)?决定|暂时不定|留待|待下次/.test(s)) {
        add('question', s)
        continue
      }
      const explicit = s.match(
        /^(?:本次|今天|本场)?(?:会议)?(目的|议题|观点|建议|我的建议|我认为|我觉得|我建议|我反对|我支持|我不同意|我提议)(?:是|为|[：:，,])?(.+)/,
      )
      if (explicit) {
        const label = explicit[1]
        const kind = label === '目的' ? 'purpose' : label === '议题' ? 'topic' : 'viewpoint'
        add(kind, kind === 'viewpoint' ? s : explicit[2])
        continue
      }
      // Preserve two distinct clauses, e.g. a release scope choice followed by an unresolved permission.
      const firstClause = s.split(/[，,]/, 1)[0]
      const separateIssue =
        /先不上|先不做|本期不上/.test(firstClause) &&
        !uncertain.test(firstClause) &&
        /，.+(?:还没定|待确认|未明确|不确定)/.test(s)
      if (
        !separateIssue &&
        uncertain.test(s) &&
        /决定|决策|结论|同意|通过|拍板|采用|达成一致|不再|暂缓|先不做|先不上/.test(s)
      ) {
        add('question', s)
        continue
      }
      const last = lastMatching(items, (i) => i.kind === 'task' && i.state !== 'omit')
      if (/^(取消|撤销|不用做|先不做了|这项取消)/.test(s)) {
        const item =
          lastMatching(items, (i) => i.kind === 'task' && similar(i.title, s)) ||
          (/^取消(了|上述任务|上一项)?$|这项取消|不用做|先不做了/.test(s) ? last : null)
        if (item) {
          item.state = 'omit'
          item.refs.push(row.id)
        }
        add('decision', s)
        continue
      }
      if (
        /决定|决策|结论|确定采用|一致同意|同意采用|达成一致|确认采用|先不上|暂不|不再|先不做|决定取消|不需要|不用|暂缓|本期不上/.test(
          s,
        )
      ) {
        const [title, ...why] = s.replace(/^(决策|决定|结论)[：:，\s]*/, '').split(/，|因为|原因是/)
        add('decision', title || s, why.filter(Boolean).join('，'))
        if (/未定|没定|待确认|未明确|不确定/.test(why.join())) add('question', why.join('，'))
        continue
      }
      if (
        /[?？]|待确认|未决|尚未|没定|不确定|待澄清|待定|还需讨论|是否|能否|风险[：:]/.test(s) &&
        !/^待办/.test(s)
      ) {
        add('question', s.replace(/^(问题|待确认|未决)[：:]/, ''))
        continue
      }
      if (
        /^(事实|数据|现状)[：:]|(?:预算|库存|单价|总额|数量|进度).{0,8}\d+(?:\.\d+)?(?:万|元|件|台|%|％)/.test(
          s,
        ) &&
        !/建议|预计|计划|负责|提交/.test(s)
      ) {
        add('fact', s.replace(/^(事实|数据|现状)[：:]/, ''))
        continue
      }
      const corrected = /^(?:不对[，,]?)?(?:改由|改成|改为|改到|换成|还是由|改)/.test(s)
      const dateString = due(s, date)
      const found = owners(s, users)
      const assignment = guarded ? namedAssignment(s, users) : undefined
      if (
        !corrected &&
        !assignment &&
        !/负责|提交|完成|交付|待办|落实|安排|行动项|任务|跟进|延期|再延|提供|发送|发给|整理|对接|牵头|推进|交初稿|交报告|给出|发出|准备|更新|补齐|发布|我来|我会/.test(
          s,
        ) &&
        !(dateString && found.length)
      )
        continue
      if (/已完成|已经提交|已交付|已经发|已发送|已发布/.test(s)) continue
      let title = s
        .replace(taskLabel, '')
        .replace(/^(请|由|让|安排|改由|改成|改为|改到|改|换成|还是由)/, '')
        .trim()
      const name = users
        .flatMap(terms)
        .sort((a, b) => b.length - a.length)
        .find((n) => title.startsWith(n))
      if (name) title = title.slice(name.length)
      title = title
        .replace(datePhrase, '')
        .replace(/^[，,：:\s]*(请|负责|牵头|来|我来|我会)?[，,：:\s]*/, '')
        .trim()
      if (assignment) title = assignment.title
      const update =
        corrected && (lastMatching(items, (i) => i.kind === 'task' && similar(i.title, title)) || last)
      if (update) {
        update.refs.push(row.id)
        update.due = dateString || update.due
        update.owner = found.length === 1 ? found[0] : ''
        update.reason = '会中有改口，请核对前后原文'
        if (title.split('，')[0].length > 4) update.title = title.split('，')[0]
      } else add('task', title || s, '', { due: dateString, owner: found.length === 1 ? found[0] : '' })
    }
  }
  const out = normalize(items, rows, users, previous, speaker)
  return {
    items: out,
    summary:
      out
        .filter((i) => i.state !== 'omit')
        .slice(0, 4)
        .map((i) => (i.kind === 'decision' ? '待确认决定：' : '') + i.title)
        .join('。') || '已记录原文，请核对并补充会议结论。',
    engine: '本地规则',
  }
}

export async function analyze(
  m: AnalysisMeeting,
  users: User[],
  previous: PreviousTask[],
  rows: TranscriptRow[],
  options: Record<string, unknown> = {},
  ownerDirectory = users,
) {
  const date = day(m.started || m.start)
  const speaker = speakerEvidence({ ...m, rows })
  if (!m.useAI) return rules(rows, date, ownerDirectory, previous, speaker)
  if (m.aiLocal) {
    const { offline } = await import('./inference.js')
    try {
      return await measured({ kind: 'llm', model: 'Qwen2.5', id: 'local' }, '会后整理', () =>
        offline(m, ownerDirectory, previous, rows, speaker),
      )
    } catch {
      return { ...rules(rows, date, ownerDirectory, previous, speaker), engine: '本地规则 · 小模型运行失败' }
    }
  }
  const draft = await summarize({
    date,
    users,
    rows,
    ...options,
    meeting: m as Parameters<typeof summarize>[0]['meeting'],
  })
  const items = normalize(draft.items, rows, ownerDirectory, previous, speaker)
  for (const item of items)
    if (
      item.kind === 'task' &&
      item.due &&
      !rows.some((r) => item.refs.includes(r.id) && due(r.text, date) === item.due)
    ) {
      item.due = ''
      item.reason = ('日期待人工确认。' + item.reason).slice(0, 1000)
    }
  return { ...draft, items, engine: 'AI · ' + (m.modelPlan?.text?.model || cfg.modelName) }
}
