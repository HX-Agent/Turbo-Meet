import { z } from 'zod'
import { dashboardSchema, policySchema, modelKind, type Policy } from './model-contracts.ts'
import fs from 'node:fs'
import { cfg, hasASR, localAI } from './config.ts'
import { atomic, db, get, put, check, hash, id, now, audit } from './db.js'

if ('exec' in db)
  db.exec(
    'CREATE TABLE IF NOT EXISTS model_calls(id text PRIMARY KEY,at_ms integer,kind text,model text,operation text,outcome text,elapsed_ms integer,input_tokens integer,output_tokens integer,audio_ms integer,cost_micro_cny integer);CREATE INDEX IF NOT EXISTS model_calls_recent ON model_calls(at_ms DESC)',
  )
const price = z.number().nonnegative().max(100000)
const profile = z.strictObject({
  id: z.string().regex(/^[\w-]{1,48}$/),
  kind: modelKind,
  label: z.string().trim().min(1).max(48),
  model: z.string().trim().min(1).max(120),
  url: z.string().url(),
  key: z.string().trim().min(1),
  inputPerMillion: price.optional(),
  outputPerMillion: price.optional(),
  perHour: price.optional(),
})
export type Profile = z.output<typeof profile>
type ModelSelection = {
  textModel?: string
  audioModel?: string
  useAI: boolean
  localText?: boolean
  liveAI?: boolean
  record?: boolean
}
export type TextMeeting = {
  useAI: boolean
  aiLocal?: boolean
  status?: string
  modelPlan?: { text?: { ref: string } | null; minutes?: Policy['minutes'] }
}
export function loadProfiles(file?: string): Profile[] {
  if (!file || cfg.trial || cfg.demo) return []
  try {
    const entries = z
      .array(profile)
      .max(24)
      .parse(JSON.parse(fs.readFileSync(file, 'utf8')))
    if (new Set(entries.map((p) => p.id)).size !== entries.length) throw Error()
    for (const p of entries) {
      const u = new URL(p.url)
      if (p.id === 'legacy' || u.protocol !== 'https:' || u.username || u.password || u.hash || u.search)
        throw Error()
    }
    return entries
  } catch {
    throw Error('请核对模型连接文件、HTTPS 地址和唯一编号')
  }
}
cfg.profiles = loadProfiles(process.env.MODEL_PROFILES_FILE)
const catalog = () => {
  if (cfg.trial) return []
  const entries = cfg.demo ? [] : [...cfg.profiles]
  if (cfg.llm && cfg.modelName && (!cfg.demo || new URL(cfg.llm).hostname === '127.0.0.1'))
    entries.push({
      id: 'legacy',
      kind: 'llm',
      label: '已配置的云端模型',
      url: cfg.llm,
      key: cfg.llmKey || '',
      model: cfg.modelName,
    })
  return entries
}
const publicProfile = (p?: Profile) =>
  p && {
    id: p.id,
    model: p.model,
    label: p.label,
    kind: p.kind,
    ref: hash(JSON.stringify([p.kind, p.id, p.model, p.url])),
  }
const match = (kind: Profile['kind'], ref?: string) =>
  catalog().find((p) => p.kind === kind && publicProfile(p)?.ref === ref)
export function resolveProfile(kind: Profile['kind'], ref?: string) {
  const p = match(kind, ref)
  if (!p) throw Error('模型原连接不可用，请恢复原配置或改用本地处理')
  return p
}
const policyId = 'modelPolicy:v1'
async function policy() {
  const stored = await get('meta', policyId)
  if (stored) {
    const { id: _, ...value } = stored
    return policySchema.parse(value)
  }
  return policySchema.parse({
    revision: 0,
    llm: publicProfile(catalog().find((p) => p.id === 'legacy'))?.ref || '',
    asr: '',
    minutes: 5,
  })
}
export async function modelOptions(current?: Policy) {
  const p = current ?? (await policy())
  return {
    minutes: p.minutes,
    llm: publicProfile(match('llm', p.llm)),
    asr: publicProfile(match('asr', p.asr)),
    local: localAI(),
    localASR: hasASR(),
  }
}
export async function saveModels(actor: string, body: unknown) {
  const next = policySchema.parse(body)
  return atomic(async () => {
    check(next.revision === (await policy()).revision, '设置已更新，请重新载入', 409)
    for (const kind of modelKind.options)
      check(!next[kind] || match(kind, next[kind]), '模型连接已变化，请重新载入', 409)
    await put('meta', { id: policyId, ...next, revision: next.revision + 1 })
    await audit(
      null,
      actor,
      '更新模型设置',
      JSON.stringify({
        llm: match('llm', next.llm)?.id,
        asr: match('asr', next.asr)?.id,
        minutes: next.minutes,
      }),
    )
    return { ok: true }
  })
}
export async function pinModels(data: ModelSelection) {
  const selected = await modelOptions()
  const cloud = !!data.textModel
  check(!data.localText || (data.useAI && !cloud), '请只选一种分析方式')
  check(
    !cloud || (data.useAI && selected.llm && data.textModel === selected.llm.ref),
    '云端分析配置已变化，请重新选择',
    409,
  )
  check(!data.useAI || cloud || selected.local, '未配置本机分析模型')
  check(!data.liveAI || cloud, '会中云端助手未获授权或未配置')
  check(
    !data.audioModel || (data.record && selected.asr?.ref === data.audioModel),
    '云端转写配置已变化，请重新选择',
    409,
  )
  return {
    aiLocal: data.useAI && !cloud,
    modelPlan: {
      text: cloud ? selected.llm : null,
      audio: data.audioModel ? selected.asr : null,
      minutes: selected.minutes,
      localText: data.useAI && !cloud ? 'Qwen2.5' : null,
      localASR: data.audioModel ? null : 'Paraformer',
    },
  }
}
export function cloudText(m: TextMeeting) {
  if (!m?.modelPlan) {
    throw Error('模型缺少本场连接记录，请使用本地处理')
  }
  if (!m.useAI || m.aiLocal) throw Error('模型未获本场授权')
  return resolveProfile('llm', m.modelPlan.text?.ref)
}
const valid = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null)
type MeteredProfile = Pick<
  Profile,
  'kind' | 'id' | 'model' | 'perHour' | 'inputPerMillion' | 'outputPerMillion'
>
export async function measured<T>(
  p: MeteredProfile,
  operation: string,
  fn: (meter: { input: unknown; output: unknown }) => Promise<T>,
  audioMs: number | null = null,
): Promise<T> {
  const start = now()
  const meter = { input: null, output: null }
  let outcome = 'failed'
  try {
    const result = await fn(meter)
    outcome = 'ok'
    return result
  } catch (e) {
    if (e instanceof Error && ['AbortError', 'TimeoutError'].includes(e.name))
      outcome = e.name === 'AbortError' ? 'cancelled' : 'timeout'
    if (e instanceof Error && 'httpStatus' in e && typeof e.httpStatus === 'number')
      outcome = 'HTTP ' + e.httpStatus
    throw e
  } finally {
    const a = valid(meter.input),
      b = valid(meter.output)
    const cost =
      p.kind === 'asr' && audioMs != null && p.perHour != null
        ? Math.round((audioMs * p.perHour) / 3.6)
        : a != null && b != null && p.inputPerMillion != null && p.outputPerMillion != null
          ? Math.round(a * p.inputPerMillion + b * p.outputPerMillion)
          : null
    try {
      await db
        .prepare('INSERT INTO model_calls VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          id(),
          start,
          p.kind,
          p.id + ' / ' + p.model,
          operation,
          outcome,
          Math.max(0, now() - start),
          a,
          b,
          audioMs,
          valid(cost),
        )
    } catch (e) {
      console.warn('模型计量记录失败', e instanceof Error ? ('code' in e ? e.code : e.name) : 'unknown')
    }
  }
}
export async function modelDashboard() {
  const current = await policy()
  const since = now() - 30 * 86400000
  const stats = await db
    .prepare(
      "SELECT kind,model,count(*) AS calls,sum(CASE WHEN outcome = 'ok' THEN 0 ELSE 1 END) AS failures,avg(elapsed_ms) AS average,sum(input_tokens) AS inputs,sum(output_tokens) AS outputs,count(input_tokens) AS metered,sum(audio_ms) AS audio,sum(cost_micro_cny) AS cost,count(cost_micro_cny) AS priced FROM model_calls WHERE at_ms>=? GROUP BY kind,model ORDER BY calls DESC",
    )
    .all(since)
  const recent = await db
    .prepare(
      'SELECT at_ms,model,operation,outcome,elapsed_ms FROM model_calls WHERE at_ms>=? ORDER BY at_ms DESC LIMIT 20',
    )
    .all(since)
  return dashboardSchema.parse({
    policy: current,
    options: await modelOptions(current),
    profiles: catalog().map(publicProfile),
    stats,
    recent,
  })
}
export function requireOK(r: Response) {
  if (!r.ok) throw Object.assign(Error('模型服务返回 ' + r.status), { httpStatus: r.status })
}
export const pruneCalls = () => db.prepare('DELETE FROM model_calls WHERE at_ms<?').run(now() - 30 * 86400000)
