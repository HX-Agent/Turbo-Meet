// Local, synthetic-only walkthrough. Requires the Vite production build.
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
fs.mkdirSync('.cache', { recursive: true })
const project = '试验台排产协调'
Object.assign(process.env, {
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/reports-demo-')),
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  DEMO: 'true',
  LLM_URL: '',
  TASK_API: '',
  WEBHOOK_URL: '',
  LOCAL_AI: 'false',
  DECISION_APPROVERS: JSON.stringify({ [project]: ['u1'] }),
})
const { app } = await import('../server/api.js')
const { seed, create, setProcessing, review, resolveItem, signDecision, taskChange } =
  await import('../server/domain.js')
const { get, put, db, userToken } = await import('../server/db.js')
const { tick } = await import('../server/jobs.js')
const { parseText } = await import('../server/extract.js')
const { changeIssue } = await import('../server/issues.js')
await seed()
async function publish(date, title, text, minutes, sign = false) {
  const start = Date.parse('2025-' + date + 'T09:00:00+08:00')
  const m = await create({ title, project_id: project, participants: ['u1', 'u2'], start }, 'u0')
  m.rows = parseText(text)
  await setProcessing(m)
  await tick('media')
  const draft = get('meeting', m.id)
  await review(draft, draft, true)
  if (minutes) {
    draft.started = start
    draft.ended = start + minutes * 60000
    await put('meeting', draft)
    for (const [sid, uid, offset] of [
      ['a', 'u0', 0],
      ['b', 'u1', 0],
      ['c', 'u2', 5],
      ['d', 'u1', 10],
    ]) {
      db.prepare(
        'INSERT INTO attendance_sessions(meeting_id,sid,subject_id,joined_ms,left_ms) VALUES(?,?,?,?,?)',
      ).run(draft.id, sid, uid, start + offset * 60000, draft.ended)
    }
  }
  if (sign)
    await signDecision(draft, 'u1', {
      item_id: draft.items.find((i) => i.kind === 'decision').id,
      rev: draft.rev,
      confirm: true,
    })
  return get('meeting', m.id)
}
async function finish(m) {
  const t = get('task', m.items.find((i) => i.kind === 'task').task_id)
  await taskChange(t, t.owner, { status: 'done', note: '已交付试验组' })
}
await publish('04-03', '试验组月例会', '设备是否到位？')
await publish('05-05', '试验组月例会', '台架是否完成检修？', 25)
await publish('05-19', '设备排程评审', '决定优先安排一号台架检修。\n李工明天提交检修清单。', 45, true)
await publish('05-27', '资源分配协调会', '决定暂时借用备用设备。')
const a = await publish('06-03', '试验组月例会', '耐久试验能否按期完成？\n李工明天提交试验计划。', 30)
await finish(a)
const b = await publish('06-06', '台架故障复盘', '传感器是否需要更换？\n陈工明天提交检测结果。', 40)
await resolveItem(b, {
  item_id: b.items.find((i) => i.kind === 'question').id,
  rev: b.rev,
  reason: '传感器已更换',
})
await finish(b)
const c = await publish(
  '06-11',
  '设备排程评审',
  '决定下周启用二号台架。\n陈工明天提交耐久试验排程表。',
  45,
  true,
)
await changeIssue(project, 'u0', {
  action: 'link',
  issue: { mid: a.id, item: a.items.find((i) => i.kind === 'question').id },
  source: { mid: c.id, item: c.items.find((i) => i.kind === 'decision').id },
})
await publish('06-16', '项目进度同步', '决定追加一轮高温测试。')
const d = await publish('06-23', '试验窗口调整', '李工明天提交设备运行记录。', 35)
await finish(d)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
const { cfg } = await import('../server/config.ts')
cfg.base = base
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const p = await browser.newPage({ viewport: { width: 1432, height: 1080 } })
  p.setDefaultTimeout(6500)
  p.on('response', (r) => {
    if (r.status() >= 400) console.warn(r.status(), r.url())
  })
  await p.context().addCookies([{ name: 'ameet', value: await userToken('u0'), url: base }])
  await p.goto(base + '/#/project/' + encodeURIComponent(project))
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  const wait = (text) => p.getByText(text, { exact: true }).first().waitFor()
  const select = p.getByLabel('选择周期内日期')
  await click('项目报告')
  await wait('本期没有可统计的会议')
  await select.fill('2025-06-15')
  await wait('7.17 人时')
  await wait('75%')
  await wait('50%')
  assert.equal(await p.locator('.reportSource').count(), 5)
  await p.getByText(/疑似每月召开/).waitFor()
  await select.blur()
  await p.screenshot({ path: '.cache/report-desktop.png', fullPage: true })
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await p.screenshot({ path: '.cache/report-mobile.png', fullPage: true })
  await click('上期来源')
  assert.equal(await p.locator('.reportSource').count(), 3)
  await click('本期来源')
  await p.getByLabel('按类型分析').selectOption('生产运营')
  assert.equal(await p.locator('.reportSource').count(), 2)
  const download = p.waitForEvent('download')
  await click('导出报告')
  const txt = fs.readFileSync(await (await download).path(), 'utf8')
  assert.match(txt, /设备排程评审/)
  assert.ok(txt.includes('#/meeting/' + c.id + '/'))
  assert.doesNotMatch(txt, /试验组月例会/)
  const category = p.getByLabel('会议分类 · 试验窗口调整')
  await category.selectOption('专项协调')
  await p
    .locator('.reportSource select option:checked')
    .filter({ hasText: '已修正' })
    .waitFor({ state: 'attached' })
  await category.selectOption('')
  await p
    .locator('.reportSource select option:checked')
    .filter({ hasText: '已修正' })
    .waitFor({ state: 'detached' })
  await click('归档本期')
  await p.getByText(/已归档 · /).waitFor()
  assert.equal(await p.locator('.reportSource select').count(), 0)
  const history = p.getByLabel('历史报告')
  const snapshot = await history.inputValue()
  assert.ok(snapshot)
  await history.selectOption('')
  await category.waitFor()
  await history.selectOption(snapshot)
  await p.getByText(/已归档 · /).waitFor()
  const sub = p.getByRole('checkbox', { name: /自动归档个人月报/ })
  await sub.click()
  await p.getByText(/自动归档个人月报 · 下次/).waitFor()
  await sub.click()
  await wait('自动归档个人月报')
  await click('周报')
  await select.fill('2025-06-11')
  await wait('2.17 人时')
  await click('季报')
  await select.fill('2025-06-11')
  await wait('9 场')
  console.log('PASS desktop/mobile project reports, period, category, history, export, opt-in')
} finally {
  await browser.close()
  server.close()
  db.close()
}
