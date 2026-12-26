import fs from 'node:fs'
import { validateTaskConfig } from './task-port.ts'
import type { Profile } from './models.ts'
import path from 'node:path'
if (!process.env.AMEET_SERVER && fs.existsSync('.env')) process.loadEnvFile('.env')
const e = process.env
const serverMode = e.AMEET_SERVER === '1'
const databaseDriver = (e.DATABASE_DRIVER || (serverMode ? 'postgres' : 'sqlite')) as 'postgres' | 'sqlite'
if (!['postgres', 'sqlite'].includes(databaseDriver)) throw Error('DATABASE_DRIVER 必须是 postgres 或 sqlite')
function required(key: string): string {
  if (!e[key]) throw Error('缺少服务器配置 ' + key)
  return e[key]
}
export function credential(key: string): string {
  return fs.readFileSync(required(key + '_FILE'), 'utf8').trim() || required(key)
}
const host = e.HOST || '127.0.0.1',
  port = Number(e.PORT || 3860)
export type Config = {
  serverMode: boolean
  databaseDriver: 'postgres' | 'sqlite'
  databaseURL?: string
  host: string
  port: number
  base: string
  dir: string
  model: string
  diarizationModel: string
  demo: boolean
  trial: boolean
  guestOrigin: string
  days: number
  lk?: string
  publicLK?: string
  key?: string
  secret?: string
  llm?: string
  llmKey?: string
  approvers: Map<string, string[]>
  modelName?: string
  profiles: Profile[]
  hook?: string
  hookKey?: string
  taskApi?: string
  taskToken?: string
  taskConnection?: string
  taskLabel?: string
  taskProjects: string[] | null
}
export const cfg: Config = {
  serverMode,
  databaseDriver,
  databaseURL: e.DATABASE_URL,
  host,
  port,
  base: (e.BASE_URL || 'http://127.0.0.1:' + port).replace(/\/$/, ''),
  dir: path.resolve(e.DATA_DIR || 'data'),
  model: path.resolve(e.ASR_MODEL_DIR || 'models'),
  diarizationModel: path.resolve(
    e.DIARIZATION_MODEL_DIR || path.join(e.ASR_MODEL_DIR || 'models', 'diarization'),
  ),
  demo: e.DEMO === 'true',
  trial: e.AMEET_INTERNET_TRIAL === '1',
  guestOrigin: '',
  days: Number(e.RETENTION_DAYS || 30),
  lk: serverMode ? required('LIVEKIT_INTERNAL_URL') : e.LIVEKIT_URL,
  publicLK: serverMode ? required('LIVEKIT_PUBLIC_URL') : undefined,
  key: serverMode ? credential('LIVEKIT_KEY') : e.LIVEKIT_KEY,
  secret: serverMode ? credential('LIVEKIT_SECRET') : e.LIVEKIT_SECRET,
  llm: e.LLM_URL,
  llmKey: e.LLM_KEY_FILE ? credential('LLM_KEY') : e.LLM_KEY,
  approvers: new Map(Object.entries(JSON.parse(e.DECISION_APPROVERS || '{}'))),
  modelName: e.LLM_MODEL,
  profiles: [],
  hook: e.WEBHOOK_URL,
  hookKey: e.WEBHOOK_SECRET,
  taskApi: e.TASK_API?.replace(/\/$/, ''),
  taskToken: e.TASK_API && e.TASK_TOKEN_FILE ? credential('TASK_TOKEN') : e.TASK_TOKEN,
  taskConnection: e.TASK_CONNECTION || (serverMode ? '' : 'default'),
  taskLabel: e.TASK_LABEL?.trim(),
  taskProjects: e.TASK_API && e.TASK_PROJECTS ? JSON.parse(e.TASK_PROJECTS) : null,
}
for (const [project, ids] of cfg.approvers) {
  if (
    !project.trim() ||
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id))
  )
    throw Error('请检查 DECISION_APPROVERS 项目及用户 ID')
}
if (serverMode && databaseDriver !== 'postgres') throw Error('服务器模式必须使用 PostgreSQL')
if (databaseDriver === 'postgres' && !e.DATABASE_URL) {
  for (const key of ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD_FILE']) required(key)
}
if (serverMode) {
  if (
    cfg.llm &&
    (!cfg.modelName ||
      !cfg.llmKey ||
      !cfg.llm.startsWith('https://') ||
      new URL(cfg.llm).username ||
      new URL(cfg.llm).password)
  )
    throw Error('云端模型须配置 HTTPS 地址、模型和密钥')
  for (const key of ['BASE_URL', 'DATA_DIR']) required(key)
  if (
    cfg.demo ||
    cfg.trial ||
    !cfg.base.startsWith('https://') ||
    new URL(cfg.base).origin !== cfg.base ||
    !cfg.publicLK?.startsWith('wss://') ||
    !cfg.lk?.startsWith('ws://')
  )
    throw Error('请检查 DEMO、BASE_URL 和 LiveKit 内外网地址')
}
if (cfg.trial && (cfg.demo || host !== '127.0.0.1' || cfg.base !== 'http://127.0.0.1:' + port))
  throw Error('互联网试会须使用独立的本机主持端和正式数据目录')
if (
  cfg.demo &&
  (host !== '127.0.0.1' ||
    !['127.0.0.1', 'localhost'].includes(new URL(cfg.base).hostname) ||
    cfg.hook ||
    cfg.taskApi)
)
  throw Error('体验模式仅限本机，不能配置外发和办公系统')
if (!(Number.isInteger(cfg.days) && cfg.days > 0)) throw Error('RETENTION_DAYS 必须为正整数')
if (cfg.hook && !cfg.hookKey) throw Error('请配置 WEBHOOK_SECRET')
validateTaskConfig(cfg)
export const modelFile = () =>
  ['model.int8.onnx', 'model.onnx'].map((x) => path.join(cfg.model, x)).find((x) => fs.existsSync(x))
export const hasASR = () => !!modelFile() && fs.existsSync(path.join(cfg.model, 'tokens.txt'))
export const hasLK = () => Boolean(cfg.lk && cfg.key && cfg.secret)
export const localAI = () =>
  process.env.LOCAL_AI !== 'false' &&
  fs.existsSync(path.join(cfg.model, 'qwen.gguf')) &&
  fs.existsSync('server/local/node_modules/node-llama-cpp/package.json')
export const hasLLM = () => Boolean(cfg.llm && cfg.modelName) || localAI()
export const media = path.join(cfg.dir, 'media')
