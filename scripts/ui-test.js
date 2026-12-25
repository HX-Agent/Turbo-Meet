import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
fs.mkdirSync('.cache', { recursive: true })
Object.assign(process.env, {
  HOST: '127.0.0.1',
  PORT: '3869',
  DEMO: 'true',
  BASE_URL: 'http://127.0.0.1:3869',
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/ui-')),
  WEBHOOK_URL: '',
  TASK_API: '',
  LLM_URL: '',
  LOCAL_AI: 'false',
})
const { app } = await import('../server/api.js')
const { seed } = await import('../server/domain.js')
const { tick } = await import('../server/jobs.js')
await seed()
const server = app.listen(3869, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
const errors = []
const create = async () => {
  const p = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  p.setDefaultTimeout(8000)
  p.on('pageerror', (e) => errors.push(e.message))
  return p
}
const p = await create()
const base = process.env.BASE_URL
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
const shot = (name) => p.screenshot({ path: '.cache/ui-' + name + '.png' })
const noOverflow = async (p) => {
  const offenders = await p.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth
      ? []
      : [...document.querySelectorAll('body *')]
          .filter((e) => e.getBoundingClientRect().right > innerWidth)
          .map((e) => e.tagName + '.' + e.className)
          .slice(0, 10),
  )
  assert.deepEqual(offenders, [], p.url() + ' ' + offenders.join(' '))
}
const failOnce = (pattern) => p.route(pattern, (r) => r.abort(), { times: 1 })
const req = async (url, data) => {
  const r = await p.request.fetch(base + '/api/' + url, { method: data ? 'POST' : 'GET', data })
  assert.ok(r.ok(), url + ' ' + r.status())
  return r.json()
}
try {
  await failOnce('**/api/workspace')
  await p.goto(base)
  await click(p, '重新连接')
  await p.getByText('近期会议').waitFor()
  await shot('home')
  await click(p, '全部会议')
  const search = p.locator('#librarySearch')
  await failOnce('**/api/meetings?*')
  await search.fill('反馈下周三')
  await click(p, '重试搜索')
  await p.getByText('1 场', { exact: true }).waitFor()
  await search.fill('无任何结果xyz')
  await p.getByText('没有匹配的会议').waitFor()
  await click(p, '重置筛选')
  await p.getByLabel('起始日期').fill('2028-10-01')
  await p.getByLabel('截止日期').fill('2027-10-01')
  await p.getByText('截止日期不能早于起始日期').waitFor()
  await click(p, '重置筛选')
  await p.getByText('变频器采购进度协调会', { exact: true }).first().click()
  await p.getByText('审核发布').waitFor()
  console.log('PASS offline recovery, search retry, clear and invalid date range')
  const other = await create()
  await other.goto(p.url())
  const summary = '.draftFields textarea'
  await other.locator(summary).fill('另一窗口的保存版本')
  await p.locator(summary).fill('保留本窗口尚未保存的内容')
  p.once('dialog', (d) => d.dismiss())
  await click(p, '全部会议')
  await p.waitForFunction(() => location.hash.includes('/meeting/'))
  assert.equal(await p.locator(summary).inputValue(), '保留本窗口尚未保存的内容')
  await click(other, '保存草稿')
  await other.getByText('草稿已保存').waitFor()
  await p.locator('.conflictPanel').waitFor()
  assert.equal(await p.locator(summary).inputValue(), '保留本窗口尚未保存的内容')
  assert.equal(await p.getByRole('button', { name: '保存草稿' }).count(), 0)
  assert.ok(await p.locator(summary).isDisabled())
  await shot('conflict')
  const download = p.waitForEvent('download')
  await click(p, '导出本页修改')
  const doc = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'))
  assert.equal(doc.summary, '保留本窗口尚未保存的内容')
  p.once('dialog', (d) => d.accept())
  await click(p, '加载最新版')
  await p.waitForFunction((s) => document.querySelector(s)?.value === '另一窗口的保存版本', summary)
  await other.close()
  console.log('PASS concurrent edit, navigation guard, local JSON export and latest version')
  for (const width of [390, 320]) {
    await p.setViewportSize({ width, height: 800 })
    await noOverflow(p)
  }
  await p.goto(base + '/#/home')
  await p.getByText('近期会议').waitFor()
  await noOverflow(p)
  await click(p, '搜索')
  await search.waitFor()
  await p.waitForFunction(() => document.activeElement?.id === 'librarySearch')
  await noOverflow(p)
  await p.getByText('交付里程碑同步会', { exact: true }).first().click()
  await click(p, '会前设备检查')
  await click(p, '摄像头')
  await p.waitForFunction(() => document.querySelector('.deviceBody video')?.videoWidth > 0)
  await p.evaluate(
    () => (window.track = document.querySelector('.deviceBody video').srcObject.getTracks()[0]),
  )
  await noOverflow(p)
  await click(p, '麦克风')
  await p.getByText(/请说几句话/).waitFor()
  assert.equal(await p.evaluate(() => window.track.readyState), 'ended')
  await click(p, '扬声器')
  await p.getByText(/如果没有听到提示音/).waitFor()
  await click(p, '摄像头')
  await p.waitForFunction(() => document.querySelector('.deviceBody video')?.videoWidth > 0)
  await p.evaluate(
    () => (window.track = document.querySelector('.deviceBody video').srcObject.getTracks()[0]),
  )
  await p.setViewportSize({ width: 390, height: 844 })
  await p.evaluate(() => window.scrollTo(0, 0))
  assert.ok(await p.locator('.lobbyControls').evaluate((el) => el.getBoundingClientRect().top < 300))
  await shot('device')
  await click(p, '会前设备检查')
  assert.equal(await p.evaluate(() => window.track.readyState), 'ended')
  console.log('PASS 320/390 responsive layout, camera, microphone, speaker and track cleanup')
  const { id } = await req('meetings', { title: '多段会议回归' })
  const text = Array.from(
    { length: 300 },
    (_, i) => '测试员：回归资料ALPHA' + String(i + 1).padStart(3, '0') + '。',
  ).join('\n')
  await req('meetings/' + id + '/import', { text, consent: true })
  await tick('media')
  await p.goto(base + '/#/meeting/' + id)
  await p.getByText('300 段', { exact: true }).waitFor()
  assert.equal(await p.locator('.quote').count(), 60)
  await click(p, '下一页')
  await p.getByText('2 / 5').waitFor()
  await p.getByLabel('搜索发言人或关键词').fill('alpha299')
  await p
    .locator('.quote')
    .getByText(/ALPHA299/)
    .waitFor()
  assert.equal(await p.locator('.quote').count(), 1)
  const txt = p.waitForEvent('download')
  await click(p, '导出原文')
  assert.equal(fs.readFileSync(await (await txt).path(), 'utf8').split(/\r?\n/).length, 300)
  await click(p, '显示所有原文')
  await p.getByText('1 / 5').waitFor()
  await noOverflow(p)
  await p.goto(base + '/#/tasks/pendingMine')
  await p.getByText('我的待办', { exact: true }).waitFor()
  await noOverflow(p)
  await p.setViewportSize({ width: 390, height: 844 })
  await shot('tasks')
  await click(p, '重置筛选')
  assert.deepEqual(errors, [])
  console.log('PASS 300 rows, pagination, case-insensitive search, full TXT and task filters')
} catch (e) {
  console.error(e, errors)
  await shot('failure')
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
