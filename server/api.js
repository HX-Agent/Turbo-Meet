import express from 'express'
import { modelDashboard, modelOptions, saveModels, resolveProfile } from './models.ts'
import { probeSchema } from './model-contracts.ts'
import { probeASR, stopAudio } from './cloud-audio.ts'
import { probeLLM } from './agent-model.ts'
import { diarizationStatus } from './diarization.ts'
import { configuration, saveSources, importDirectory } from './integrations.ts'
import {
  readSandboxState,
  configureSandbox,
  runSandboxScenario,
  fixedIntegrationFixtures,
} from './integration-sandbox.ts'
import { connected, destination, externalTask } from './task-port.ts'
import { readReport, saveReport, subscribe, changeCategory } from './reports.js'
import { issueView, changeIssue } from './issues.js'
import { listFollowups, carryFollowup, convertFollowup } from './followups.js'
import { attendance, sampleAttendance, receiveAttendance } from './attendance.js'
import {
  applyAttendanceFacts,
  canViewAttendance,
  computeImportDigest,
  computeMonthlyStats,
  queryMonthlyDetails,
} from './monthly-attendance.ts'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'csv-parse/sync'
import { z } from 'zod'
import { cfg, media, hasLK, hasASR, hasLLM, localAI } from './config.ts'
import {
  atomic,
  check,
  db,
  id,
  now,
  all,
  get,
  put,
  people,
  update,
  hash,
  secret,
  userToken,
  password,
  valid,
  meeting,
  visibleTasks,
  events,
  notice,
  audit,
  emit,
  enqueue,
  requireRev,
  meetingHistory,
  notifications,
  markRead,
  meetingsInState,
  attendanceDocuments,
} from './db.js'
import {
  canSign,
  signDecision,
  create,
  invite,
  detail,
  listFor,
  review,
  taskChange,
  taskProposals,
  taskDeliveries,
  decideTaskProposal,
  reopenTaskProposal,
  retryTaskDelivery,
  retryTaskDeliveries,
  previewPublish,
  setProcessing,
  cancelLiveMeeting,
  resolveItem,
} from './domain.js'
import {
  autoCloseSchema,
  evaluateEmptyMeeting,
  evaluateSoloAutoClose,
} from './meeting-lifecycle.ts'
import { taskProposalDecisionSchema } from './task-changes.ts'
import { parseText } from './extract.ts'
import { day } from './extract.ts'
import {
  currentSpeakerReview,
  applySpeakerReview,
  previewSpeakerReview,
  presentSpeakerView,
  summarizeSpeakerAttendance,
} from './speaker-review.ts'
import { ask, observe, preview, refreshPreview, stopAgent } from './agent.ts'
import * as live from './live.js'
import { convert } from './audio.ts'
import {
  chair,
  manages,
  canReview,
  permissions,
  roleChange,
  changeRole,
  successionTimer,
  succeed,
} from './roles.js'

export const app = express()
const api = express.Router(),
  root = '/meetings/:mid'
const file = multer({ dest: media, limits: { files: 1, fileSize: 300 * 1024 * 1024, fields: 5 } })
const locks = new Set()
const succession = successionTimer()
async function transition(mid, fn) {
  check(!locks.has(mid), '会议正在变更，请稍后重试', 409)
  locks.add(mid)
  try {
    return await fn()
  } finally {
    locks.delete(mid)
  }
}
const loginAttempts = new Map()
const cookieName = cfg.trial ? 'ameet_trial' : 'ameet'
const cookiePattern = new RegExp('(?:^|; )' + cookieName + '=([^;]+)')
const ready = (m) => ['scheduled', 'live'].includes(m.status)
function consent(m, body) {
  if (m.modelPlan?.audio)
    check(body.audioConsent === m.modelPlan.audio.ref, '请单独同意音频发送至指定云端转写服务', 403)
  check((!m.record && !m.useAI) || body.consent === true, '需同意录音、转写或模型处理告知')
}
async function authenticated(req, res, next) {
  const bearer = req.get('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  const key = bearer || req.get('Cookie')?.match(cookiePattern)?.[1] || ''
  const session = await db
    .prepare('SELECT uid,kind FROM sessions WHERE hash=? AND expires>? AND kind=?')
    .get(hash(key), now(), bearer ? 'agent' : 'web')
  req.uid = session?.uid
  req.key = hash(key)
  req.agent = !!bearer
  next()
}
function webOnly(req) {
  check(!req.agent, '此操作必须由本人在网页端执行', 403)
}
async function host(req) {
  return await meeting(req.params.mid, req.uid, true)
}
async function read(req) {
  return await meeting(req.params.mid, req.uid)
}
async function manager(req) {
  const m = await read(req)
  check(
    (m.status === 'live' ? manages(m, req.uid) : m.host === req.uid) && (!req.agent || req.uid === m.host),
    '无权访问或会议不存在',
    404,
  )
  return m
}
async function assistantMeeting(req) {
  const m = await read(req)
  check(
    m.status === 'live' ? manages(m, req.uid) : m.host === req.uid || canReview(m, req.uid),
    '无权访问或会议不存在',
    404,
  )
  return m
}
async function authUser(req, res, uid) {
  const token = await userToken(uid)
  res.cookie(cookieName, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: cfg.base.startsWith('https:'),
    maxAge: 604800000,
  })
  res.json({ uid })
}
app.disable('x-powered-by')
if (cfg.serverMode) app.set('trust proxy', 1)
if (cfg.serverMode)
  app.post(
    '/internal/livekit',
    express.text({ type: 'application/webhook+json', limit: '1mb' }),
    receiveAttendance,
  )
app.get('/livez', (req, res) => res.json({ alive: true }))
app.get('/readyz', async (req, res) => {
  const status = {
    database: false,
    migrated: false,
    livekit: false,
    asr: hasASR(),
    llm: hasLLM(),
    diarization: diarizationStatus().available,
  }
  try {
    await db.prepare('SELECT 1').get()
    status.database = true
    const options = await modelOptions()
    status.llm = options.local || !!options.llm
    status.asr = options.localASR || !!options.asr
    status.migrated =
      !cfg.serverMode ||
      !!(await db.prepare("SELECT 1 FROM schema_migrations WHERE name='007_task_delivery.sql'").get())
  } catch {}
  try {
    await live.service().listRooms()
    status.livekit = true
  } catch {}
  res.status(status.database && status.migrated && status.livekit ? 200 : 503).json(status)
})
app.use((req, res, next) => {
  if (cfg.trial && req.get('host') !== new URL(cfg.base).host) return res.sendStatus(403)
  res.set({
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
  })
  next()
})
app.use('/api', api)
api.use(
  (req, res, next) => {
    if (cfg.demo) check(['localhost', '127.0.0.1'].includes(req.hostname), '仅限本机', 403)
    if (cfg.serverMode) {
      check(req.get('host') === new URL(cfg.base).host, '访问地址不匹配', 403)
      if (req.method !== 'GET' && !/^Bearer .+$/.test(req.get('Authorization') || ''))
        check(req.get('Origin') === cfg.base, '缺少可信来源', 403)
    }
    if (req.method !== 'GET' && req.get('Origin'))
      check(
        req.get('Origin') === cfg.base ||
          (cfg.demo && ['http://localhost:' + cfg.port, 'http://127.0.0.1:5173'].includes(req.get('Origin'))),
        '不允许的请求来源',
        403,
      )
    next()
  },
  express.json({ limit: '3mb' }),
  authenticated,
)
api.get('/health', (req, res) =>
  res.json({ ok: true, service: 'AMeet', trial: cfg.trial, online: !!cfg.guestOrigin }),
)
api.get('/session', async (req, res) =>
  res.json({
    uid: req.uid,
    demo: cfg.demo,
    trial: cfg.trial,
    users: cfg.demo ? (await people()).filter((u) => !u.disabled) : [],
    needsAdmin: cfg.serverMode && !(await db.prepare('SELECT 1 FROM users LIMIT 1').get()),
    setup: !cfg.serverMode && cfg.host === '127.0.0.1' && !(await people()).length,
  }),
)
api.post('/login', async (req, res) => {
  const { uid, pass } = z
    .object({ uid: z.string().max(80), pass: z.string().max(128).default('') })
    .parse(req.body)
  const key = req.ip
  const failures = (loginAttempts.get(key) || []).filter((t) => now() - t < 60000)
  check(failures.length < 12, '尝试次数过多，请稍候', 429)
  const user = await get('user', uid)
  if (!user || user.disabled || !(cfg.demo || valid(pass, user.pw))) {
    loginAttempts.set(key, [...failures, now()])
    check(false, '账号或密码错误', 401)
  }
  loginAttempts.delete(key)
  await authUser(req, res, uid)
})
const person = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  name: z.string().trim().min(1).max(40),
  department: z.string().max(60).default(''),
  aliases: z.string().max(500).default(''),
  pass: z.string().max(128).optional(),
})
async function saveUser(data, admin = false) {
  const { aliases, pass, ...u } = person.parse(data)
  check(
    !['__proto__', 'constructor', 'prototype', 'system', 'office'].includes(u.id) &&
      !/^rec-|^guest-/.test(u.id),
    '请更换人员编号',
  )
  const old = await get('user', u.id)
  check(cfg.demo || (!pass && old) || pass?.length >= 10, '新增用户需设置至少 10 位密码')
  if (pass) await db.prepare('DELETE FROM sessions WHERE uid=?').run(u.id)
  await put('user', {
    ...old,
    ...u,
    admin: admin || old?.admin || false,
    pw: pass ? password(pass) : old?.pw,
    aliases: aliases
      .split(/[|、,，]/)
      .map((s) => s.trim())
      .filter(Boolean),
  })
}
api.post('/setup', async (req, res) => {
  check(
    !cfg.serverMode && cfg.host === '127.0.0.1' && !cfg.demo && !(await people()).length,
    '已初始化或服务不处于本机模式',
    403,
  )
  await atomic(async () => {
    check(!(await people()).length, '已初始化', 403)
    await saveUser(req.body, true)
    if (cfg.trial) {
      const trial = (await all('meeting')).find((m) => m.host === 'system' && m.status === 'scheduled')
      if (trial) {
        trial.host = req.body.id
        await update(trial)
        await audit(trial.id, trial.host, '接管首次试会')
      }
    }
  })
  await authUser(req, res, req.body.id)
})
export async function guestMeeting(mid, body) {
  const m = await get('meeting', mid)
  check(
    m?.guest?.expires > now() &&
      m.guest.hash === hash(String(body.code)) &&
      ready(m) &&
      (!cfg.trial || (cfg.guestOrigin && m.guest.origin === cfg.guestOrigin)),
    '访客链接已失效',
    404,
  )
  return m
}
export function guestInfo(m) {
  return {
    title: m.title,
    record: m.record,
    useAI: m.useAI,
    aiLocal: !!m.aiLocal,
    liveAI: !!m.liveAI,
    cloudAudio: m.modelPlan?.audio || null,
    status: m.status,
    days: cfg.days,
  }
}
async function recordConsent(m, uid) {
  if (!cfg.serverMode) return
  for (const scope of [
    ...(m.record ? ['capture', 'transcript'] : []),
    ...(m.modelPlan?.audio ? ['cloud_audio'] : []),
    ...(m.useAI ? [m.aiLocal ? 'local_text' : 'cloud_text'] : []),
  ])
    await db
      .prepare('INSERT INTO consent_events(meeting_id,subject_id,scope) VALUES(?,?,?)')
      .run(m.id, uid, scope)
}
export async function admitGuest(m, body) {
  check(m.status === 'live', '请等候主持人开始会议')
  consent(m, body)
  const uid = 'guest-' + id()
  const name = z.string().trim().min(1).max(32).parse(body.name)
  await recordConsent(m, uid)
  await audit(m.id, uid, '访客入会', name)
  return live.grant(m, uid, name + '（访客）')
}
api.post('/guest/:mid', async (req, res) => {
  res.json(
    await atomic(async () => {
      const m = await guestMeeting(req.params.mid, req.body)
      check(!locks.has(m.id), '会议正在切换状态', 409)
      return req.body.name ? await admitGuest(m, req.body) : guestInfo(m)
    }),
  )
})
api.use((req, res, next) => {
  check(req.uid, '请重新登录', 401)
  next()
})
const monthlyQuery = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  project: z.string().trim().min(1).max(120).optional(),
  mid: z.string().trim().min(1).max(120).optional(),
  status: z.enum(['all', 'verified', 'pending']).default('all'),
})
async function monthlySource(uid, { project, mid }) {
  const [users, documents] = await Promise.all([people(), attendanceDocuments(uid)])
  const meetings = documents.filter((m) => canViewAttendance(m, uid) && (!project || m.project_id === project))
  const sessionsByMid = new Map()
  const mids = meetings.filter((m) => !mid || m.id === mid).map((m) => m.id)
  for (let n = 0; n < mids.length; n += 300) {
    const keys = mids.slice(n, n + 300)
    const where = ' WHERE meeting_id IN (' + keys.map(() => '?').join(',') + ')'
    for (const row of await db.prepare('SELECT * FROM attendance_sessions' + where).all(...keys)) {
      if (!sessionsByMid.has(row.meeting_id)) sessionsByMid.set(row.meeting_id, [])
      sessionsByMid.get(row.meeting_id).push(row)
    }
  }
  return { users, meetings, sessionsByMid }
}
function monthlyHandler(compute) {
  return async (req, res) => {
    webOnly(req)
    const { month = day().slice(0, 7), ...filters } = monthlyQuery.parse(req.query)
    const { meetings, sessionsByMid, users } = await monthlySource(req.uid, filters)
    res.json(compute(meetings, sessionsByMid, users, { ...filters, uid: req.uid, month }))
  }
}
api.get('/stats/monthly', monthlyHandler(computeMonthlyStats))
api.get('/stats/monthly/details', monthlyHandler(queryMonthlyDetails))
api.post('/logout', async (req, res) => {
  await db.prepare('DELETE FROM sessions WHERE hash=?').run(req.key)
  res.clearCookie(cookieName).json({})
})
api.post('/token', async (req, res) => {
  webOnly(req)
  await db.prepare("DELETE FROM sessions WHERE uid=? AND kind='agent'").run(req.uid)
  res.json({ token: req.body.revoke ? null : await userToken(req.uid, 'agent') })
})
api.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
  res.write(': ready\n\n')
  const send = () => res.write('data: update\n\n')
  const timer = setInterval(() => res.write(': ping\n\n'), 18000)
  events.on(req.uid, send)
  res.on('close', () => {
    clearInterval(timer)
    events.off(req.uid, send)
  })
})
api.use('/models', async (req, res, next) => {
  webOnly(req)
  const actor = await get('user', req.uid)
  check(actor?.admin && !actor.disabled, '仅管理员可管理模型', 403)
  next()
})
api.get('/models', async (req, res) => res.json(await modelDashboard()))
api.post('/models', async (req, res) => res.json(await saveModels(req.uid, req.body)))
const probes = new Set()
api.post('/models/probe', async (req, res) => {
  const { kind, ref } = probeSchema.parse(req.body)
  check(!probes.has(ref), '连接测试正在进行', 429)
  probes.add(ref)
  try {
    const profile = resolveProfile(kind, ref)
    await audit(null, req.uid, '测试模型连接', profile.id)
    if (kind === 'llm') await probeLLM(profile)
    else await probeASR(profile)
    res.json({ ok: true })
  } catch (e) {
    check(
      false,
      e.httpStatus ? '连接测试失败，HTTP ' + e.httpStatus : '连接或响应校验失败，请核对服务端配置',
      502,
    )
  } finally {
    probes.delete(ref)
  }
})
api.use('/integrations', async (req, res, next) => {
  webOnly(req)
  const actor = await get('user', req.uid)
  check(actor?.admin && !actor.disabled, '仅管理员可维护接入配置', 403)
  next()
})
api.get('/integrations', async (req, res) => res.json(await configuration()))
api.post('/integrations/sources', async (req, res) => res.json(await saveSources(req.uid, req.body)))
api.post('/integrations/directory', async (req, res) => res.json(await importDirectory(req.uid, req.body)))
api.get('/integrations/sandbox', async (req, res) =>
  res.json({ ...(await readSandboxState()), fixtures: fixedIntegrationFixtures() }),
)
api.post('/integrations/sandbox/config', async (req, res) =>
  res.json(await configureSandbox(req.uid, req.body)),
)
api.post('/integrations/sandbox/simulate', async (req, res) =>
  res.json(await runSandboxScenario(req.uid, req.body)),
)
api.get('/users', async (req, res) => res.json(await people()))
api.post('/users', async (req, res) => {
  webOnly(req)
  check((await get('user', req.uid))?.admin, '仅管理员可维护通讯录', 403)
  let rows = [req.body]
  if (req.body.csv) {
    try {
      rows = parse(req.body.csv, { columns: true, trim: true, bom: true, skip_empty_lines: true })
    } catch {
      check(false, 'CSV 格式错误')
    }
    check(rows.length > 0 && rows.length <= 500, '每次导入 1 至 500 位成员')
  }
  await atomic(async () => {
    if (req.body.createOnly)
      check(!(await get('user', req.body.id)), '人员 ID 已存在，请改用其他编号或编辑原成员', 409)
    check(
      new Set(rows.map((row) => row.id)).size === rows.length,
      '文件中存在重复的人员 ID，请核对后重新导入',
    )
    for (const row of rows) await saveUser(row)
  })
  res.json(await people())
})
// A reassigned task can outlive its first meeting. Its new recipients do not
// inherit the old meeting's minutes, handover notes or original item identifiers.
async function taskViews(uid, tasks) {
  const list = tasks || (await visibleTasks(uid))
  const historyIds = new Set()
  for (const t of list) {
    for (const e of t.history) if (e.mid && e.mid !== t.mid) historyIds.add(e.mid)
    if (t.origin?.mid && t.origin.mid !== t.mid) historyIds.add(t.origin.mid)
  }
  const readable = new Set()
  if (historyIds.size) {
    if (cfg.serverMode) {
      const { rows } = await db.query(
        `SELECT mm.meeting_id FROM meeting_members mm JOIN meetings m ON m.id=mm.meeting_id
        WHERE mm.user_id=$1 AND mm.meeting_id=ANY($2::text[]) AND NOT mm.blocked AND m.status='published'`,
        [uid, [...historyIds]],
      )
      for (const row of rows) readable.add(row.meeting_id)
    } else
      for (const mid of historyIds) {
        const m = await get('meeting', mid)
        if (
          m?.status === 'published' &&
          (m.host === uid || m.participants.includes(uid)) &&
          !m.blocked.includes(uid)
        )
          readable.add(mid)
      }
  }
  const allProposals = await taskProposals(uid, 'pending')
  const pendingByTask = new Map()
  for (const p of allProposals) pendingByTask.set(p.taskId, (pendingByTask.get(p.taskId) || 0) + 1)
  return list.map((t) => {
    const allowed = (mid) => mid === t.mid || readable.has(mid)
    let source = t.origin?.mid || t.history.find((e) => e.mid)?.mid || t.mid
    const history = t.history.filter((e) => {
      source = e.mid || source
      return allowed(source)
    })
    return {
      ...t,
      delivery: externalTask(t)
        ? { label: t.delivery?.label || '原外部系统', paused: !connected(cfg, t) }
        : undefined,
      url: connected(cfg, t) ? t.url : undefined,
      history,
      revision: t.history.length,
      pendingProposals: pendingByTask.get(t.id) || 0,
      origin: allowed(t.origin?.mid) ? t.origin : undefined,
    }
  })
}
api.get('/workspace', async (req, res) => {
  const uid = req.uid
  const models = await modelOptions()
  const [users, meetings, tasks, notices, taskChanges] = await Promise.all([
    people(),
    listFor(uid),
    taskViews(uid),
    notifications(uid),
    taskProposals(uid, 'pending'),
  ])
  res.json({
    uid,
    users,
    meetings,
    tasks,
    taskChanges,
    notices,
    config: {
      demo: cfg.demo,
      trial: cfg.trial,
      guestReady: !!cfg.guestOrigin,
      asr: hasASR(),
      llm: !!models.llm || models.local,
      models: { ...models, diarization: diarizationStatus() },
      localAI: localAI(),
      live: hasLK(),
      task: !!cfg.taskApi,
      hook: !!cfg.hook,
      days: cfg.days,
    },
  })
})
api.post('/seen', async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(128).optional() }).parse(req.body)
  await atomic(() => markRead(req.uid, id))
  res.json({})
})
api.get('/reports', async (req, res) => {
  webOnly(req)
  res.json(await readReport(req.uid, req.query))
})
api.post('/reports/archive', async (req, res) => {
  webOnly(req)
  res.json(await saveReport(req.uid, req.body))
})
api.post('/reports/subscribe', async (req, res) => {
  webOnly(req)
  res.json(await subscribe(req.uid, req.body))
})
api.post(root + '/category', async (req, res) => {
  webOnly(req)
  res.json(await changeCategory(req.uid, req.params.mid, req.body))
})
api.post(root + '/attendance-facts', async (req, res) => {
  webOnly(req)
  res.json(
    await atomic(async () => {
      const m = await host(req)
      requireRev(m, req.body?.rev)
      const facts = applyAttendanceFacts(m, req.body, req.uid, await people())
      const formatTime = (ms) => ms == null
        ? '待补'
        : new Date(ms + 28800000).toISOString().slice(0, 16).replace('T', ' ')
      const details = [
        req.body.reason.trim(),
        req.body.actualStartMs !== undefined || req.body.actualEndMs !== undefined
          ? `实际时间 ${formatTime(facts.actualStartMs)} 至 ${formatTime(facts.actualEndMs)}`
          : '',
        facts.manualAttendees.length ? '人工记录 ' + facts.manualAttendees.length + ' 条' : '',
        facts.sharedDeviceSubjectIds.length ? '共用设备 ' + facts.sharedDeviceSubjectIds.length + ' 个' : '',
      ]
        .filter(Boolean)
        .join(' · ')
      await audit(m.id, req.uid, '更新出席核实事实', details)
      m.attendanceFacts = facts
      await update(m)
      return { attendanceFacts: facts, rev: m.rev }
    }),
  )
})
api.get('/issues', async (req, res) => {
  webOnly(req)
  const { project, mid } = z
    .object({ project: z.string().trim().min(1).max(120), mid: z.string().max(120).optional() })
    .parse(req.query)
  res.json(await issueView(project, req.uid, mid))
})
api.post('/issues', async (req, res) => {
  webOnly(req)
  res.json(await changeIssue(req.body?.project, req.uid, req.body))
})
api.get('/followups', async (req, res) => {
  webOnly(req)
  const { project, mid } = z
    .object({ project: z.string().trim().min(1).max(120), mid: z.string().max(120).optional() })
    .parse(req.query)
  res.json(await listFollowups(project, req.uid, mid))
})
api.post(root + '/followups/carry', async (req, res) => {
  webOnly(req)
  res.json(await carryFollowup(req.params.mid, req.uid, req.body))
})
api.post(root + '/followups/:id/convert', async (req, res) => {
  webOnly(req)
  res.json(await convertFollowup(req.params.mid, req.uid, req.params.id, req.body))
})
api.get('/tasks', async (req, res) => res.json(await taskViews(req.uid)))
api.get('/tasks/:id', async (req, res) => {
  const visible = (await taskViews(req.uid)).find((t) => t.id === req.params.id)
  check(visible, '任务不存在或无权查看', 404)
  const [proposals, deliveries] = await Promise.all([
    taskProposals(req.uid, '', visible.id),
    taskDeliveries(req.uid, visible.id),
  ])
  res.json({ ...visible, proposals, deliveries })
})
api.post('/tasks/:id/retry-deliveries', async (req, res) => {
  webOnly(req)
  res.json(await atomic(() => retryTaskDeliveries(req.params.id, req.uid)))
})
api.get('/task-changes', async (req, res) => {
  webOnly(req)
  const status = z.string().max(100).optional().parse(req.query.status)
  const taskId = z.string().max(120).optional().parse(req.query.taskId)
  res.json(await taskProposals(req.uid, status || '', taskId || ''))
})
api.post('/task-changes/:id/approve', async (req, res) => {
  webOnly(req)
  const { reason } = taskProposalDecisionSchema.parse(req.body || {})
  res.json(await atomic(() => decideTaskProposal(req.params.id, req.uid, true, reason)))
})
api.post('/task-changes/:id/reject', async (req, res) => {
  webOnly(req)
  const { reason } = taskProposalDecisionSchema.parse(req.body || {})
  res.json(await atomic(() => decideTaskProposal(req.params.id, req.uid, false, reason)))
})
api.post('/task-changes/:id/reopen', async (req, res) => {
  webOnly(req)
  const { reason } = taskProposalDecisionSchema.parse(req.body || {})
  res.json(await atomic(() => reopenTaskProposal(req.params.id, req.uid, reason)))
})
api.post('/task-deliveries/:id/retry', async (req, res) => {
  webOnly(req)
  res.json(await atomic(() => retryTaskDelivery(req.params.id, req.uid)))
})
api.post('/tasks/:id', async (req, res) => {
  webOnly(req)
  res.json(
    await atomic(async () => {
      const t = await get('task', req.params.id)
      check(t, '任务不存在', 404)
      return (await taskViews(req.uid, [await taskChange(t, req.uid, req.body)]))[0]
    }),
  )
})
api.get('/meetings', async (req, res) =>
  res.json(
    await listFor(
      req.uid,
      z
        .object({
          project_id: z.string().optional(),
          q: z.string().optional(),
          from: z.string().optional(),
          to: z.string().optional(),
          person: z.string().optional(),
        })
        .parse(req.query),
    ),
  ),
)
api.post('/meetings', async (req, res) => {
  if (req.agent)
    check(!req.body.useAI && !req.body.audioModel && !req.body.textModel, '外部模型须由主持人开启', 403)
  const key = req.get('Idempotency-Key')
  check(!key || key.length <= 200, '请求编号过长')
  const m = await atomic(async () => {
    const k = key && hash(req.uid + '|' + key),
      v = k && (await get('request', k))
    if (v) {
      check(v.body === hash(JSON.stringify(req.body)), '请求编号已用于不同参数', 409)
      return await meeting(v.mid, req.uid)
    }
    const result = await create(req.body, req.uid)
    if (k) await put('request', { id: k, mid: result.id, body: hash(JSON.stringify(req.body)) })
    return result
  })
  res.json({ id: m.id, meeting_id: m.id, link: cfg.base + '/#/meeting/' + m.id, status: m.status })
})
const needsCloudAudio = (m) =>
  !!(
    m.modelPlan?.audio &&
    m.media.some(
      (t) =>
        t.transcribedTo == null ||
        !fs.existsSync(path.join(media, t.id + '.wav')) ||
        (fs.statSync(path.join(media, t.id + '.wav')).size - 44) / 32000 > t.transcribedTo,
    )
  )
api.get(root, async (req, res) => {
  const m = await read(req),
    dto = await detail(m, req.uid, req.agent)
  if (!req.agent) {
    dto.permissions = permissions(m, req.uid)
    if (dto.permissions.review) dto.taskRoute = destination(cfg, m.project_id)
    if (canSign(m, req.uid)) dto.permissions.sign = true
    if (dto.permissions.manage) dto.preview = preview(m)
    if (dto.permissions.manage) dto.unavailable = m.blocked.filter((uid) => m.participants.includes(uid))
  }
  if (req.uid === m.host) {
    if (m.status === 'failed') dto.needsCloudAudio = needsCloudAudio(m)
    if (!req.agent) dto.attendance = await attendance(m)
    dto.jobs = await db
      .prepare(
        "SELECT id,type,state,attempt,error FROM jobs WHERE mid=? AND type IN ('write','webhook','sync')",
      )
      .all(m.id)
    dto.versions = await meetingHistory('version', m.id)
  }
  res.json(dto)
})
async function speakerReviewMeeting(req, editing = false) {
  webOnly(req)
  const m = await read(req)
  check(
    !/^(guest-|rec-)/.test(req.uid) &&
      !m.blocked?.includes(req.uid) &&
      (m.host === req.uid || canReview(m, req.uid)),
    '无权访问或会议不存在',
    404,
  )
  if (editing) check(m.status === 'review' && !m.purged, '当前会议不可核对发言人', 409)
  return m
}
function speakerReviewDetail(m, users) {
  return {
    rev: m.rev,
    review: currentSpeakerReview(m),
    speakerView: presentSpeakerView(m, users),
    speakerAttendance: summarizeSpeakerAttendance(m),
  }
}
api.get(root + '/speaker-review', async (req, res) => {
  const m = await speakerReviewMeeting(req)
  res.json(speakerReviewDetail(m, await people()))
})
api.post(root + '/speaker-review/preview', async (req, res) => {
  const m = await speakerReviewMeeting(req, true)
  res.json(await previewSpeakerReview(m, req.body, await people()))
})
api.post(root + '/speaker-review', async (req, res) => {
  const result = await atomic(async () => {
    const m = await speakerReviewMeeting(req, true)
    check(!locks.has(m.id), '会议正在变更，请稍后重试', 409)
    const users = await people()
    await applySpeakerReview(m, req.body, req.uid, users)
    await update(m)
    await audit(m.id, req.uid, '核对共麦发言人', '共用音轨 ' + (m.speakerReview?.sharedTrackIds?.length || 0) + ' 条')
    return speakerReviewDetail(m, users)
  })
  res.json(result)
})
api.get(root + '/preview', async (req, res) => {
  webOnly(req)
  const m = await manager(req)
  check(m.status === 'live', '会议已结束', 409)
  res.json(preview(m) || { through: 0, pending: m.rows.length, revision: 0 })
})
api.post(root + '/agent/ask', async (req, res) => {
  webOnly(req)
  const m = await assistantMeeting(req)
  check(!locks.has(m.id), '会议状态正在切换', 409)
  const answer = await ask(m, req.body, req.uid)
  await assistantMeeting(req)
  res.json(answer)
})
api.post(root + '/agent/preview', async (req, res) => {
  webOnly(req)
  const m = await manager(req)
  check(!locks.has(m.id), '会议状态正在切换', 409)
  const data = await refreshPreview(m.id)
  check(manages(await read(req), req.uid), '主持权限已变更', 403)
  res.json(data)
})
api.post(root + '/agent/stop-audio', async (req, res) => {
  webOnly(req)
  await atomic(async () => {
    const m = await manager(req)
    check(m.status === 'live' && !locks.has(m.id) && m.modelPlan?.audio, '云端转写未开启或会议已结束', 409)
    m.modelPlan.previousAudio = m.modelPlan.audio
    m.modelPlan.audio = null
    m.modelPlan.localASR = 'Paraformer'
    m.audioPaused = false
    stopAudio(m.id)
    await update(m)
    await audit(m.id, req.uid, '停止云端转写', '后续音频仅限本地处理')
  })
  res.json({})
})
api.post(root + '/agent/stop', async (req, res) => {
  webOnly(req)
  await atomic(async () => {
    const m = await read(req)
    check(chair(m) === req.uid, '仅当前主持人可停止会中分析', 403)
    check(m.status === 'live' && !locks.has(m.id), '会议已结束或正在结束', 409)
    stopAgent(m.id)
    m.useAI = false
    m.liveAI = false
    m.aiLocal = false
    await update(m)
    await audit(m.id, req.uid, '关闭本场模型分析')
  })
  res.json({})
})
api.post(root + '/invite', async (req, res) => {
  const users = z.array(z.string().max(64)).max(200).parse(req.body.participants)
  const m = await atomic(async () => {
    const m = req.agent ? await manager(req) : await read(req)
    check(permissions(m, req.uid).invite, '无法邀请成员', 403)
    check(ready(m) && !locks.has(m.id), '会议已结束或正在变更')
    const added = users.filter((u) => u !== m.host && !m.participants.includes(u))
    await invite(m, users, req.uid)
    if (m.status === 'live')
      for (const uid of new Set(added)) await notice(uid, m.id, '会议已开始 · ' + m.title)
    await update(m)
    if (added.length)
      await emit(m.id, 'meeting.invited', {
        participants: [...new Set(added)],
        link: cfg.base + '/#/meeting/' + m.id,
      })
    return m
  })
  res.json({ participants: m.participants })
})
api.post(root + '/rsvp', async (req, res) => {
  await atomic(async () => {
    const m = await read(req)
    check(ready(m) && req.uid !== m.host, '无法回复邀请')
    const choice = z.enum(['accepted', 'declined']).parse(req.body.choice)
    if (m.rsvp[req.uid] !== choice) {
      m.rsvp[req.uid] = choice
      await update(m, false)
      await notice(
        m.host,
        m.id,
        (await get('user', req.uid)).name + (choice === 'accepted' ? '接受' : '拒绝') + '了邀请 · ' + m.title,
      )
    }
  })
  res.json({})
})
async function issueGuest(m, revoke, by) {
  check(ready(m), '会议已结束')
  const code = secret()
  if (cfg.trial && !revoke) check(cfg.guestOrigin, '公网入口尚未连接，请稍后重试', 503)
  m.guest = revoke ? null : { hash: hash(code), expires: now() + 86400000, origin: cfg.guestOrigin }
  await update(m, false)
  await audit(m.id, by, m.guest ? '创建访客链接' : '撤销访客链接')
  return m.guest ? (cfg.guestOrigin || cfg.base) + '/#/guest/' + m.id + '/' + code : null
}
// The first admin claims this silent waiting room at local setup. No default password.
export async function reserveTrial() {
  check(cfg.trial && !cfg.demo && cfg.guestOrigin && !(await people()).length)
  return await atomic(async () => {
    const m =
      (await all('meeting')).find((m) => m.host === 'system' && m.status === 'scheduled') ||
      (await create({ title: 'AMeet 异地试会' }, 'system'))
    return { host: cfg.base + '/#/meeting/' + m.id, guest: await issueGuest(m, false, 'system') }
  })
}
api.post(root + '/guest', async (req, res) => {
  webOnly(req)
  res.json({ link: await atomic(async () => issueGuest(await manager(req), req.body.revoke, req.uid)) })
})
api.post(root + '/cancel', async (req, res) => {
  webOnly(req)
  await atomic(async () => {
    const m = await host(req)
    check(m.status === 'scheduled' && !locks.has(m.id), '会议已开始')
    m.status = 'cancelled'
    await update(m)
    for (const uid of m.participants) await notice(uid, m.id, '已取消 · ' + m.title)
    await emit(m.id, 'meeting.cancelled')
  })
  res.json({})
})
api.post(root + '/join', async (req, res) => {
  webOnly(req)
  let m = await read(req)
  check(!locks.has(m.id), '正在切换会议状态，请稍候')
  check(ready(m) && !m.blocked.includes(req.uid), '无法进入会议')
  consent(m, req.body)
  if (m.status === 'scheduled') {
    check(m.host === req.uid, '等待主持人开始会议')
    locks.add(m.id)
    try {
      await live.open(m)
      await atomic(async () => {
        m = await read(req)
        check(m.status === 'scheduled', '会议状态已变化', 409)
        m.status = 'live'
        m.started = now()
        await update(m)
        for (const uid of m.participants)
          if (m.rsvp[uid] !== 'declined') await notice(uid, m.id, '会议已开始 · ' + m.title)
      })
    } catch {
      check(false, '无法连接 LiveKit 或录音服务，请检查服务状态', 503)
    } finally {
      locks.delete(m.id)
    }
    observe(m)
  }
  await recordConsent(m, req.uid)
  await audit(m.id, req.uid, m.record ? '同意录音并请求入会' : '请求入会')
  res.json(await live.grant(m, req.uid, (await get('user', req.uid)).name))
})
api.post(root + '/roles', async (req, res) => {
  webOnly(req)
  const change = roleChange.parse(req.body)
  const { mid } = req.params
  await transition(mid, async () => {
    let online
    const m = await read(req)
    check(manages(m, req.uid), '仅当前主持人可在会中转交', 403)
    check(change.uid === m.host || m.participants.includes(change.uid), '只能转交给内部成员')
    try {
      online = live.onlineIds(await live.service().listParticipants(mid))
    } catch {
      check(false, '无法核对在线成员，请重试', 503)
    }
    await changeRole(mid, req.uid, change, online)
  })
  res.json({})
})
api.post(root + '/moderate', async (req, res) => {
  webOnly(req)
  const { uid, op } = z.object({ uid: z.string(), op: z.enum(['remove', 'mute']) }).parse(req.body)
  await transition(req.params.mid, async () => {
    const m = await manager(req)
    check(
      m.status === 'live' && uid !== req.uid && uid !== chair(m) && !uid.startsWith('rec-'),
      '无法管理此成员',
      403,
    )
    await live.moderate(m, uid, op)
    await atomic(async () => {
      if (op === 'remove') {
        const cur = await manager(req)
        cur.blocked.push(uid)
        if (uid.startsWith('guest-')) cur.guest = null
        await update(cur, false)
      }
      await audit(m.id, req.uid, op, uid)
    })
  })
  res.json({})
})
api.post(root + '/note', async (req, res) => {
  webOnly(req)
  const text = z.string().trim().min(1).max(3000).parse(req.body.text)
  const m = await atomic(async () => {
    const m = await manager(req)
    check(m.status === 'live' && !locks.has(m.id), '会议未开始或正在结束')
    const requestId = z.string().uuid().optional().parse(req.body.requestId)
    if (requestId) {
      const prior = m.rows.find((r) => r.id === requestId)
      if (prior) {
        check(
          prior.source === 'note' && prior.text === text && (prior.author || m.host) === req.uid,
          '笔记请求编号已被使用',
          409,
        )
        return m
      }
    }
    m.rows.push({
      id: requestId || id(),
      at: Math.round((now() - m.started) / 1000),
      text,
      source: 'note',
      author: req.uid,
      speaker: '主持人笔记 · ' + (await get('user', req.uid)).name,
    })
    await update(m, false)
    return m
  })
  observe(m)
  res.json({})
})
api.post(root + '/sign-decision', async (req, res) => {
  webOnly(req)
  await atomic(async () => signDecision(await read(req), req.uid, req.body))
  res.json({})
})
api.post(root + '/resolve', async (req, res) => {
  webOnly(req)
  await atomic(async () => resolveItem(await host(req), req.body))
  res.json({})
})
const emptySince = new Map()
export async function reconcile() {
  const meetings = await meetingsInState('live')
  const active = new Set(meetings.map((m) => m.id))
  succession.prune(active)
  for (const mid of emptySince.keys()) if (!active.has(mid)) emptySince.delete(mid)
  for (const m of meetings) {
    if (locks.has(m.id)) continue
    try {
      const s = live.service(),
        rooms = await s.listRooms([m.id])
      const participants = rooms.length ? await s.listParticipants(m.id) : []
      await sampleAttendance(m.id, participants).catch(() => console.warn('出席采样失败', m.id))
      const present = participants.some((p) => !p.identity.startsWith('rec-'))
      const online = live.onlineIds(participants)
      if (succession.observe(m, online, now()) && !locks.has(m.id)) {
        await transition(m.id, async () => {
          const fresh = live.onlineIds(await s.listParticipants(m.id))
          if ((await succeed(m, fresh)) || fresh.has(chair(m))) succession.clear(m.id)
        })
      }
      if (present) {
        emptySince.delete(m.id)
        continue
      }
      if (!emptySince.has(m.id)) emptySince.set(m.id, now())
      const attendanceRows = await db
        .prepare('SELECT subject_id,joined_ms,last_seen_ms,left_ms FROM attendance_sessions WHERE meeting_id=?')
        .all(m.id)
      const latest = await get('meeting', m.id)
      const decision = evaluateEmptyMeeting({
        meeting: latest || m,
        attendanceRows,
        emptySinceMs: emptySince.get(m.id),
        nowMs: now(),
      })
      if (decision.action === 'wait' || locks.has(m.id)) continue
      locks.add(m.id)
      try {
        await live.close(m.id)
        const current = await get('meeting', m.id)
        if (current?.status === 'live') {
          if (decision.action === 'cancel') {
            await atomic(async () => {
              await cancelLiveMeeting(current, 'system', '空会超时自动取消（满10分钟且无有效参会记录）')
            })
          } else {
            await atomic(async () => {
              await setProcessing(current, decision.endedAt)
              await audit(m.id, 'system', '空房三分钟后自动结束（按最后离会时间结算）')
            })
          }
        }
        stopAgent(m.id)
        emptySince.delete(m.id)
      } finally {
        locks.delete(m.id)
      }
    } catch {
      succession.clear(m.id)
      console.warn('无法核对房间状态', m.id)
    }
  }
}
api.post(root + '/end', async (req, res) => {
  webOnly(req)
  await transition(req.params.mid, async () => {
    let m = await manager(req)
    check(m.status === 'live', '会议未开始或正在结束')
    stopAgent(m.id)
    try {
      if (cfg.serverMode) {
        try {
          await sampleAttendance(m.id, await live.service().listParticipants(m.id))
        } catch {
          console.warn('结束时出席采样失败', m.id)
        }
      }
      await live.close(m.id)
      await atomic(async () => {
        m = await manager(req)
        check(m.status === 'live', '会议状态已变化', 409)
        await setProcessing(m)
        await audit(m.id, req.uid, '结束会议')
      })
    } catch {
      observe(await manager(req))
      check(false, '无法关闭 LiveKit 房间，请检查服务后重试', 503)
    }
  })
  res.json({})
})
api.post(root + '/auto-close', async (req, res) => {
  webOnly(req)
  const { lastActiveMs } = autoCloseSchema.parse(req.body || {})
  const outcome = await transition(req.params.mid, async () => {
    let m = await manager(req)
    check(m.status === 'live', '会议未开始或正在结束', 409)
    try {
      const participants = await live.service().listParticipants(m.id)
      const human = participants.filter((p) => !p.identity.startsWith('rec-'))
      check(human.length <= 1, '会议室仍有其他成员，已取消自动结束', 409)
      if (cfg.serverMode) {
        try {
          await sampleAttendance(m.id, participants)
        } catch {
          console.warn('自动结束时出席采样失败', m.id)
        }
      }
    } catch (e) {
      if (e?.status) throw e
    }
    const attendanceRows = await db
      .prepare('SELECT subject_id,joined_ms,last_seen_ms,left_ms FROM attendance_sessions WHERE meeting_id=?')
      .all(m.id)
    const decision = evaluateSoloAutoClose({
      meeting: m,
      attendanceRows,
      nowMs: now(),
      lastActiveMs,
    })
    stopAgent(m.id)
    try {
      await live.close(m.id)
    } catch {
      observe(await manager(req))
      check(false, '无法关闭 LiveKit 房间，请检查服务后重试', 503)
    }
    return atomic(async () => {
      m = await manager(req)
      check(m.status === 'live', '会议状态已变化', 409)
      if (decision.action === 'cancel') {
        await cancelLiveMeeting(m, req.uid, '单人静默超时自动取消（无有效参会记录）')
        return { action: 'cancelled' }
      }
      await setProcessing(m, decision.endedAt)
      await audit(m.id, req.uid, '单人静默超时自动结束会议')
      return { action: 'ended', ended: m.ended }
    })
  })
  res.json(outcome)
})
api.post(root + '/import', webOnlyCheck, file.single('audio'), async (req, res) => {
  let output,
    committed = false
  try {
    const m = await host(req)
    check(!locks.has(m.id) && m.status === 'scheduled', '只能向未开始的会议导入资料')
    check(req.body.consent === 'true' || req.body.consent === true, '请确认已获资料处理授权')
    const text = z
      .string()
      .max(600000)
      .parse(req.body.text || '')
    const rows = parseText(text)
    check(rows.length || req.file, '请提供音频或原文')
    check(rows.length <= 16000 && rows.every((r) => r.text.length < 12000), '原文过长，请按发言分行')
    const tracks = []
    let importDigest
    if (req.file) {
      if (m.modelPlan?.audio)
        check(req.body.audioConsent === m.modelPlan.audio.ref, '请确认云端音频授权', 403)
      const format = new Map([
        ['.wav', 'wav'],
        ['.mp3', 'mp3'],
        ['.m4a', 'mov'],
        ['.mp4', 'mov'],
        ['.webm', 'matroska'],
        ['.ogg', 'ogg'],
        ['.flac', 'flac'],
      ]).get(path.extname(req.file.originalname).toLowerCase())
      check(format, '不支持的录音格式')
      importDigest = await computeImportDigest(text, req.file.path)
      const track = { id: id(), speaker: '导入录音', offset: 0 }
      output = path.join(media, track.id + '.wav')
      try {
        await convert({ ...req.file, format }, output)
      } catch {
        check(false, '音频解码失败，请检查文件及长度')
      }
      tracks.push(track)
    } else importDigest = await computeImportDigest(text)
    await atomic(async () => {
      const current = await host(req)
      check(!locks.has(m.id) && current.status === 'scheduled', '会议已开始')
      current.rows = rows
      current.media = tracks
      current.imported = true
      current.importDigest = importDigest
      await audit(
        m.id,
        req.uid,
        '确认资料授权并导入',
        tracks.length && m.modelPlan?.audio ? '云端音频 · ' + m.modelPlan.audio.model : '',
      )
      if (cfg.serverMode && tracks.length && m.modelPlan?.audio)
        await db
          .prepare('INSERT INTO consent_events(meeting_id,subject_id,scope) VALUES(?,?,?)')
          .run(m.id, req.uid, 'cloud_audio')
      await setProcessing(current)
    })
    committed = true
    res.json({})
  } finally {
    if (req.file) fs.rmSync(req.file.path, { force: true })
    if (output && !committed) fs.rmSync(output, { force: true })
  }
})
async function webOnlyCheck(req, res, next) {
  webOnly(req)
  await host(req)
  next()
}
api.get(root + '/audio/:track', async (req, res) => {
  const m = await read(req)
  check(
    !/^(guest-|rec-)/.test(req.uid) &&
      !m.blocked?.includes(req.uid) &&
      (req.uid === m.host || m.status === 'published' || (!req.agent && canReview(m, req.uid))) &&
      m.media.some((t) => t.id === req.params.track),
    '无法回放',
    404,
  )
  res.sendFile(req.params.track + '.wav', { root: media })
})
api.post(root + '/retry', async (req, res) => {
  webOnly(req)
  await atomic(async () => {
    const m = await host(req)
    check(['review', 'failed'].includes(m.status) && !m.purged, '无法重新生成')
    requireRev(m, req.body.rev)
    const originalCloud = m.useAI && !m.aiLocal
    if (req.body.localAudio !== true && needsCloudAudio(m))
      check(req.body.audioConsent === m.modelPlan.audio.ref, '请确认重试时允许发送剩余音频', 403)
    if (req.body.useAI)
      check(originalCloud ? !!m.modelPlan?.text : localAI(), '本场未授权云端分析或本地模型不可用', 403)
    if (m.modelPlan?.audio && req.body.localAudio === true) {
      m.modelPlan.previousAudio = m.modelPlan.audio
      m.modelPlan.audio = null
      m.modelPlan.localASR = 'Paraformer'
      await audit(m.id, req.uid, '重试时关闭云端转写')
    }
    m.audioPaused = false
    await put('version', {
      id: id(),
      mid: m.id,
      rev: m.rev,
      items: m.items,
      summary: m.summary,
      time: now(),
      by: req.uid,
    })
    m.useAI = req.body.useAI === true
    m.aiLocal = m.useAI && !originalCloud
    if (m.aiLocal && m.modelPlan) m.modelPlan.localText = 'Qwen2.5'
    if (!m.useAI || m.aiLocal) m.liveAI = false
    m.status = 'processing'
    await update(m)
    await db.prepare("DELETE FROM jobs WHERE mid=? AND type='analysis'").run(m.id)
    await enqueue(m.id, 'analysis', { rev: m.rev })
    await audit(m.id, req.uid, '重新生成草稿')
  })
  res.json({})
})
api.post(root + '/retry-job', async (req, res) => {
  webOnly(req)
  const m = await host(req)
  await db
    .prepare(
      "UPDATE jobs SET state='waiting',attempt=0,error=NULL,due=? WHERE mid=? AND id=? AND state='failed' AND type IN ('webhook','write','sync')",
    )
    .run(now(), m.id, req.body.id)
  res.json({})
})
api.post(root + '/publish-preview', async (req, res) => {
  webOnly(req)
  const m = await read(req)
  check(m.host === req.uid || chair(m) === req.uid, '无权访问或会议不存在', 404)
  check(m.status === 'review', '会议已经发布或正在重新整理', 409)
  check(canReview(m, req.uid), '审核权限已失效', 403)
  res.json(await previewPublish(m, req.body || {}))
})
for (const route of ['draft', 'publish'])
  api.post(root + '/' + route, async (req, res) => {
    webOnly(req)
    const key = route === 'publish' ? req.get('Idempotency-Key') : null
    check(!key || key.length <= 200, '请求编号过长')
    const out = await atomic(async () => {
      const m = await read(req)
      check(m.host === req.uid || chair(m) === req.uid, '无权访问或会议不存在', 404)
      const requestKey = key ? hash('publish|' + req.uid + '|' + m.id + '|' + key) : null
      const payloadHash = requestKey
        ? hash(
            JSON.stringify({
              rev: req.body?.rev,
              summary: req.body?.summary,
              structuredSummary: req.body?.structuredSummary,
              items: req.body?.items,
              taskChanges: req.body?.taskChanges || [],
              taskRoute: req.body?.taskRoute ?? null,
            }),
          )
        : null
      if (requestKey) {
        const existing = await get('request', requestKey)
        if (existing) {
          check(existing.body === payloadHash, '请求编号已用于不同参数', 409)
          return { ...(existing.result || { rev: m.rev }), idempotent: true }
        }
      }
      check(m.status === 'review', '会议已经发布或正在重新整理', 409)
      check(canReview(m, req.uid), '审核权限已失效', 403)
      await review(m, req.body, route === 'publish', req.uid)
      const result = { rev: m.rev }
      if (requestKey) await put('request', { id: requestKey, mid: m.id, body: payloadHash, result })
      return result
    })
    res.json(out)
  })
api.use((req, res) => res.status(404).json({ error: '接口不存在' }))
app.use(express.static('dist'))
app.use((e, req, res, next) => {
  const bad = e instanceof z.ZodError || e instanceof multer.MulterError
  const status = bad ? 400 : e.status || 500
  if (status === 500) console.error('请求异常', e.name, e.code)
  res.status(status).json({
    error: bad
      ? '请检查必填项、长度或文件大小 ' + (e.issues?.[0]?.path.join('.') || '')
      : status >= 500 && !e.status
        ? '服务处理失败，请稍后重试'
        : e.message,
  })
})
