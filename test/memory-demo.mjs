// Local, synthetic-only walkthrough. Requires the Vite production build.
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
fs.mkdirSync('.cache', { recursive: true })
const project = '试验台排产协调'
Object.assign(process.env, {
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/memory-demo-')),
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
const { seed, create, setProcessing, review, signDecision, taskChange } = await import('../server/domain.js')
const { get, db, userToken } = await import('../server/db.js')
const { tick } = await import('../server/jobs.js')
const { parseText } = await import('../server/extract.js')
const { changeIssue, issueView } = await import('../server/issues.js')
await seed()
async function publish(date, title, text) {
  const m = await create(
    {
      title,
      project_id: project,
      participants: ['u1', 'u2'],
      start: Date.parse('2026-12-' + date + 'T10:00:00+08:00'),
    },
    'u0',
  )
  m.rows = parseText(text)
  await setProcessing(m)
  await tick('media')
  const draft = get('meeting', m.id)
  await review(draft, draft, true)
  const i = draft.items.find((i) => i.kind === 'decision')
  if (i) await signDecision(draft, 'u1', { item_id: i.id, rev: draft.rev, confirm: true })
  return draft
}
const a = await publish(16, '试验资源协调会', '[00:16] 陈思雨：耐久试验能否按期完成？')
const b = await publish(
  18,
  '设备排程评审',
  '[01:03] 李明远：决定周一使用一号台架，因为原定设备需要检修。\n[01:21] 林知远：陈工下周一提交耐久试验排程表。',
)
const c = await publish(
  21,
  '试验窗口调整',
  '[03:00] 李明远：决定改为周二使用二号台架，因为一号台架仍在检修。',
)
const [root] = a.items
for (const m of [b, c])
  for (const i of m.items)
    await changeIssue(project, 'u0', {
      action: 'link',
      issue: { mid: a.id, item: root.id },
      source: { mid: m.id, item: i.id },
    })
const [old, latest] = (await issueView(project, 'u0'))[0].updates.filter((u) => u.signed)
await changeIssue(project, 'u1', { action: 'replace', previous: old.link, link: latest.link })
const t = get('task', b.items.find((i) => i.kind === 'task').task_id)
await taskChange(t, t.owner, { status: 'done', note: '排程已发给试验组' })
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
  await p.locator('.issueHeader').click()
  await p.locator('.issueLine>summary').click()
  await p
    .locator('.issueLine')
    .getByText(/已完成/)
    .waitFor()
  await p.locator('.issueLine').getByText('已被替代', { exact: true }).waitFor()
  await p.screenshot({ path: '.cache/memory-project.png', fullPage: true })
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await p.screenshot({ path: '.cache/memory-project-mobile.png', fullPage: true })
  await p.goto(base + '/#/meeting/' + c.id)
  await p.getByRole('button', { name: /会议助手/ }).click()
  await p.getByRole('button', { name: '决策变化', exact: true }).click()
  await p
    .locator('.agentAnswer')
    .getByText(/已被替代/)
    .waitFor()
  assert.equal(await p.locator('.agentAnswer .crossSource').count(), 3)
  console.log('PASS project timeline, completed task, signed change and local assistant citations')
} finally {
  await browser.close()
  server.close()
  db.close()
}
