import { z } from 'zod'
import { memoryAnswer, memoryIntent } from './issues.js'
import { signalManagers } from './roles.js'
import { cfg } from './config.ts'
import { liveMeetings, audit, check, get, now, people, visibleTasks } from './db.js'
import { analyze, day, rules } from './extract.ts'
import { aliases, askModel, type Member, type Row, type Draft } from './agent-model.ts'
import { speakerEvidence, type MeetingSource } from './speaker-review.ts'
import type { TextMeeting } from './models.ts'

type Item = Draft['items'][number] & { confirmation?: { by: string } }
type Meeting = TextMeeting & Pick<MeetingSource, 'media' | 'speakerReview'> & {
  id: string
  host: string
  participants: string[]
  project_id: string
  rows: Row[]
  status: string
  rev: number
  summary: string
  items: Item[]
  started: number
  liveAI?: boolean
  purged?: number
  expires?: number
}
type AgentContext = {
  rows: Row[]
  through: number
  revision: number
  mapper: ReturnType<typeof aliases>
  controller: AbortController
  timer?: NodeJS.Timeout
  updated?: number
  busy?: boolean
  error?: string
  analysis?: Draft & { engine: string }
}
type Task = { project_id: string; status: string; title: string; owner: string; due?: string }
const contexts = new Map<string, AgentContext>()
const activeQuestions = new Map<string, AbortController>()
const members = async (m: Meeting): Promise<Member[]> =>
  (await people()).filter((u: Member) => u.id === m.host || m.participants.includes(u.id))
const allowed = (m: Meeting) => !cfg.trial && m.useAI && !m.aiLocal && m.liveAI === true
const ordered = (rows: Row[]) => rows.slice().sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))

export function stopAgent(mid: string) {
  const c = contexts.get(mid)
  if (c) {
    clearInterval(c.timer)
    c.controller.abort()
    contexts.delete(mid)
  }
  activeQuestions.get(mid)?.abort()
}

export function observe(m: Meeting) {
  if (m.status !== 'live' || m.purged) return stopAgent(m.id)
  let c = contexts.get(m.id)
  if (!c) {
    c = { rows: [], through: 0, revision: 0, mapper: aliases(), controller: new AbortController() }
    contexts.set(m.id, c)
    if (allowed(m))
      c.timer = setInterval(
        () => refreshPreview(m.id).catch(() => {}),
        (m.modelPlan?.minutes || 5) * 60000,
      ).unref()
  }
  // Live rows are append-only. Capture the original ordering even when two tracks arrive out of order.
  c.rows = m.rows
  return c
}

export async function recoverAgents() {
  for await (const m of liveMeetings()) {
    observe(m)
    if (m.rows.length && allowed(m)) void refreshPreview(m.id).catch(() => {})
  }
}

export function preview(m: Meeting) {
  const c = contexts.get(m.id)
  if (!c || m.status !== 'live') return null
  return {
    revision: c.revision,
    through: c.through,
    updated: c.updated,
    running: !!c.busy,
    pending: Math.max(0, m.rows.length - c.through),
    error: c.error,
    analysis: c.analysis,
  }
}

export async function refreshPreview(mid: string) {
  const m: Meeting | undefined = await get('meeting', mid)
  const c = m && observe(m)
  if (!m || !c) throw Object.assign(Error('会议已结束'), { status: 409 })
  if (c.busy || c.through === c.rows.length) return preview(m)
  const snapshot = c.rows,
    through = snapshot.length,
    cloud = allowed(m)
  c.busy = true
  c.error = ''
  signalManagers(m)
  try {
    const rows = ordered(snapshot),
      users = await members(m)
    const result = cloud
      ? await analyze(m, users, [], rows, {
          newRows: ordered(snapshot.slice(c.through)),
          prior: c.analysis,
          mapper: c.mapper,
          signal: c.controller.signal,
        })
      : rules(rows, day(m.started), users, [], speakerEvidence({ ...m, rows }))
    const current = await get('meeting', mid)
    check(
      contexts.get(mid) === c &&
        current?.status === 'live' &&
        allowed(current) === cloud &&
        !current.purged &&
        current.rev === m.rev,
      '会议状态已变化，请刷新',
      409,
    )
    c.analysis = result
    c.through = through
    c.updated = now()
    c.revision++
  } catch (e) {
    if (contexts.get(mid) !== c || (e instanceof Error && 'status' in e && e.status === 409))
      throw Object.assign(Error('会议已变化，请刷新'), { status: 409 })
    c.error = '整理失败，已保留上轮结果，可稍后重试。'
  } finally {
    c.busy = false
    signalManagers((await get('meeting', mid)) || m)
  }
  return preview(await get('meeting', mid))
}

const querySchema = z
  .object({
    question: z.string().trim().min(1).max(400),
    cloud: z.boolean().default(false),
  })
  .strict()
const labels = {
  purpose: '会议目的',
  topic: '讨论议题',
  viewpoint: '关键观点',
  task: '行动项',
  fact: '事实陈述',
  decision: '待确认决策',
  question: '未决问题',
}
const states: Record<string, string> = {
  pending: '待接收',
  doing: '进行中',
  blocked: '已阻塞',
  delay: '已延期',
  wrong: '反馈误派',
}
function selectRows(rows: Row[], question: string) {
  const terms =
    question
      .toLowerCase()
      .replace(
        /请问|刚才|我们|会议|一下|什么|多少|哪些|有没有|怎么样|提到|关于|怎么说|说了|谁来|[的了吗呢]/g,
        '',
      )
      .match(/[\p{L}\d]+/gu) || []
  const keys = new Set(
    terms.flatMap((t) => (t.length < 3 ? [t] : [t, ...Array.from(t.slice(1), (_, i) => t.slice(i, i + 2))])),
  )
  const scored = rows
    .map((r, index) => {
      const text = (r.speaker + ' ' + r.text).toLowerCase()
      const score = [...keys].reduce((n, k) => n + (text.includes(k) ? k.length : 0), 0)
      return { r, index, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.index - a.index)
  return scored
    .slice(0, 8)
    .sort((a, b) => a.index - b.index)
    .map((x) => x.r)
}

async function localAnswer(m: Meeting, question: string, rows: Row[], users: Member[], actor: string) {
  const name = (id?: string | null) => users.find((u) => u.id === id)?.name || '待确认'
  if (/项目.*(未完|待办|任务|进度)|上次.*任务/.test(question)) {
    const tasks: Task[] = await visibleTasks(actor)
    const open = tasks.filter(
      (t) => t.project_id === m.project_id && !['done', 'cancelled'].includes(t.status),
    )
    return {
      tool: '项目任务',
      text: open.length
        ? open
            .slice(0, 12)
            .map(
              (t) =>
                t.title +
                ' · ' +
                name(t.owner) +
                ' · ' +
                (states[t.status] || t.status) +
                ' · ' +
                (t.due || '日期待定'),
            )
            .join('\n')
        : '当前没有你可见的未完成项目任务。',
      refs: [],
    }
  }
  const kind = /议题/.test(question)
    ? 'topic'
    : /观点|建议/.test(question)
      ? 'viewpoint'
      : /会议目的/.test(question)
        ? 'purpose'
        : /未决|没定|待确认|待讨论/.test(question)
          ? 'question'
          : /决定|决策|结论|拍板|批准|签认/.test(question)
            ? 'decision'
            : /行动项|待办|任务|负责人|谁负责|谁来做/.test(question)
              ? 'task'
              : /事实|关键数据/.test(question)
                ? 'fact'
                : ''
  if (kind || /摘要|总结|要点|回顾|重点/.test(question)) {
    const current = preview(m)
    const result: { items: Item[] } =
      m.status === 'live'
        ? current?.analysis && !current.pending
          ? current.analysis
          : rules(rows, day(m.started), users, [], speakerEvidence({ ...m, rows }))
        : m
    const included = result.items
      .filter((i) => i.state === 'include' && (!kind || i.kind === kind))
      .slice(0, 10)
    if (included.length)
      return {
        tool: '事项核对',
        text: included
          .map(
            (i) =>
              (i.kind === 'decision' && i.confirmation
                ? '已确认决策 · ' + name(i.confirmation.by)
                : labels[i.kind]) +
              ' · ' +
              i.title +
              (i.kind === 'task' ? ' · ' + name(i.owner) + ' · ' + (i.due || '日期待定') : ''),
          )
          .join('\n'),
        refs: [...new Set(included.flatMap((i) => i.refs))].slice(0, 20),
      }
    if (!kind && m.status !== 'live' && m.summary) return { tool: '会议摘要', text: m.summary, refs: [] }
    if (kind)
      return { tool: '事项核对', text: '未找到对应的' + labels[kind] + '，可改用关键词核对原文。', refs: [] }
  }
  const hits = /最近|刚才说了什么|回顾|总结|摘要/.test(question) ? rows.slice(-5) : selectRows(rows, question)
  return {
    tool: '原文检索',
    text: hits.length ? '找到以下相关原文，请结合上下文核对。' : '未找到相关原文，可换用原话中的关键词。',
    refs: hits.map((r) => r.id),
  }
}

export async function ask(m: Meeting, body: unknown, actor = m.host) {
  const { question, cloud } = querySchema.parse(body)
  check(
    ['live', 'review', 'published'].includes(m.status) && !m.purged && (!m.expires || m.expires > now()),
    '会议资料不可用',
    409,
  )
  check(!cloud || allowed(m), '本场会议未开启云端助手', 403)
  const rows = ordered(m.rows),
    users = await members(m)
  let result: { tool: string; text: string; refs: string[]; sources?: unknown[] }
  if (memoryIntent(question)) result = await memoryAnswer(m, actor, question)
  else if (!cloud || /决策|决定|拍板|批准|签认/.test(question))
    result = await localAnswer(m, question, rows, users, actor)
  else {
    check(rows.length, '暂无原文，请先添加笔记或等待转写')
    check(!activeQuestions.has(m.id), '上一个问题仍在处理', 429)
    const controller = new AbortController()
    activeQuestions.set(m.id, controller)
    try {
      const hits = selectRows(rows, question)
      const context = ordered([...new Set([...hits, ...rows.slice(-8)])]).map((r) => ({
        ...r,
        text: r.text.slice(0, 900),
      }))
      result = { tool: '云端问答', ...(await askModel(question, context, users, controller.signal, m)) }
      const current = await get('meeting', m.id)
      check(
        current &&
          allowed(current) &&
          !current.purged &&
          current.rev === m.rev &&
          current.status === m.status &&
          !controller.signal.aborted &&
          (!current.expires || current.expires > now()),
        '会议资料已变更，请重新提问',
        409,
      )
    } catch (e) {
      if (e instanceof Error && 'status' in e && e.status) throw e
      throw Object.assign(Error('云端问答未能返回有效证据，可使用本地检索。'), { status: 503 })
    } finally {
      activeQuestions.delete(m.id)
    }
  }
  await audit(
    m.id,
    actor,
    '会议助手查询',
    result.tool + ' · 引用 ' + (result.sources?.length ?? result.refs.length) + ' 段',
  )
  return result
}
