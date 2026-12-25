import { chromium } from 'playwright-core'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import assert from 'node:assert/strict'
process.env.HOST = '127.0.0.1'
process.env.PORT = '3862'
process.env.DEMO = 'true'
process.env.BASE_URL = 'http://127.0.0.1:3862'
process.env.DATA_DIR = fs.mkdtempSync(path.resolve('.cache/browser-'))
process.env.WEBHOOK_URL = process.env.TASK_API = process.env.LLM_URL = ''
const { app } = await import('../server/api.js')
const { startJobs } = await import('../server/jobs.js')
const { seed } = await import('../server/domain.js')
const { relay } = await import('../server/loopback.js')
const url = process.env.BASE_URL
await seed()
await startJobs()
if (!process.env.NO_RTC) relay()
const server = app.listen(3862, '127.0.0.1')
const video = path.resolve('.cache/test-video.y4m')
if (!fs.existsSync(video))
  execFileSync(
    ffmpeg.path,
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=15',
      '-t',
      '2',
      '-pix_fmt',
      'yuv420p',
      video,
    ],
    { windowsHide: true },
  )
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--use-file-for-fake-video-capture=' + video,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--no-first-run',
  ],
})
const errors = []
const create = async (width, height) => {
  const p = await browser.newPage({ viewport: { width, height } })
  p.on('pageerror', (e) => {
    console.log('PAGE ERROR', e.message)
    errors.push(e)
  })
  p.on('response', (r) => {
    if (r.status() >= 400) {
      console.log('HTTP', r.status(), r.url())
      errors.push(r.status())
    }
  })
  p.on('console', (m) => {
    if (m.type() === 'error') console.log('console', m.text().slice(0, 240))
  })
  p.on('dialog', (d) => d.accept())
  p.setDefaultTimeout(10000)
  await p.goto(url)
  await p.getByText('近期会议').waitFor()
  return p
}
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
const shot = (p, name) => p.screenshot({ path: '.cache/' + name + '.png', fullPage: true })
let p
try {
  p = await create(1440, 960)
  await shot(p, 'home')
  const phone = await create(390, 844)
  await shot(phone, 'mobile')
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await phone.getByText('变频器采购进度协调会', { exact: true }).first().click()
  await phone.getByText('审核发布').waitFor()
  await shot(phone, 'mobile-review')
  const agent = phone.getByRole('region', { name: '会议助手' })
  await agent.getByRole('button', { name: /会议助手/ }).click()
  await agent.getByLabel('向会议助手提问').fill('供应商什么时候到货')
  await agent.getByRole('button', { name: '发送问题' }).click()
  await agent.getByText('供应商反馈下周三可以到货。').click()
  await phone.locator('.quote.active').filter({ hasText: '供应商反馈' }).waitFor()
  await agent.getByText('引用所选原文起草行动项').click()
  await phone
    .locator('.item.hold')
    .filter({ has: phone.getByLabel('行动项内容') })
    .waitFor()
  await agent.getByText('项目未完任务').click()
  await agent.getByText('项目任务', { exact: true }).waitFor()
  await agent.getByText('有哪些决定').click()
  await agent.getByText('事项核对', { exact: true }).waitFor()
  await shot(phone, 'mobile-agent')
  console.log('OK private meeting agent, evidence link, held item, project lookup')
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await phone.close()
  await click(p, '导入记录')
  await p.getByPlaceholder('例如，项目进度协调会').fill('自动验收会')
  await click(p, '填入示例')
  await p.locator('input[type=checkbox]').last().check()
  await click(p, '生成纪要草稿')
  await p.getByText('审核发布').waitFor({ timeout: 120000 })
  if (fs.existsSync('models/qwen.gguf'))
    await p
      .getByText(/本地 Qwen2.5/)
      .first()
      .waitFor()
  await shot(p, 'review')
  await click(p, '保存草稿')
  await p.getByText('草稿已保存').waitFor()
  await p.waitForTimeout(400)
  await click(p, '审核发布')
  await click(p, '确认发布并下发')
  await p.getByText('导出纪要').waitFor()
  await p.getByText('任务中心').first().click()
  await p.getByText('提交设备清单', { exact: true }).click()
  await click(p, '保存进展')
  await p.getByText('进行中').first().waitFor()
  console.log('OK mobile, import, review, publish, accept')
  if (!process.env.NO_RTC) {
    await p.getByText('工作台').first().click()
    await click(p, '发起会议')
    await p.getByPlaceholder('例如，项目进度协调会').fill('双端验收')
    await p.locator('.chooser button').filter({ hasText: '李明远' }).click()
    await p.locator('input[name=record]').check()
    await click(p, '创建并前往会前准备')
    await p.getByText('会前准备').waitFor()
    const joinURL = p.url()
    await p.locator('label.check input').check()
    await click(p, '开始会议')
    await p.locator('.lk-control-bar').waitFor({ timeout: 25000 })
    const other = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    other.on('console', (event) => {
      if (['warning', 'error'].includes(event.type())) console.log('client', event.text().slice(0, 180))
    })
    other.on('pageerror', (e) => console.log('client error', e.message))
    await other.request.post(url + '/api/login', { data: { uid: 'u1' } })
    await other.goto(joinURL)
    await other.locator('label.check input').check()
    await click(other, '进入会议')
    await other.locator('.lk-control-bar').waitFor({ timeout: 20000 })
    await p.locator('.roomSide .line').filter({ hasText: '李明远' }).waitFor()
    await other.bringToFront()
    await other.waitForTimeout(1300)
    await other.locator('button[data-lk-source=microphone]').first().click()
    await other.waitForTimeout(900)
    await other.locator('button[data-lk-source=camera]').first().click()
    await other.waitForTimeout(2500)
    await shot(other, 'participant')
    await p.bringToFront()
    console.log(
      'local video',
      await other.locator('video').count(),
      'received',
      await p.locator('video').count(),
    )
    await p.locator('video').first().waitFor({ state: 'attached', timeout: 15000 })
    await p.waitForFunction(
      () =>
        document.querySelector('video')?.videoWidth > 0 && document.querySelector('video').currentTime > 0.5,
    )
    await p.locator('.roomSide textarea').fill('决定通过验收，因为已完成测试')
    await click(p, '添加笔记')
    await p.locator('.agentBox').getByText('立即整理').click()
    await p.locator('.agentEntry').filter({ hasText: '通过验收' }).waitFor()
    assert.equal(await other.locator('.agentBox').count(), 0)
    await p.waitForTimeout(1600)
    await p.waitForFunction(
      () =>
        document.querySelector('video')?.videoWidth > 0 && document.querySelector('video').currentTime > 2,
    )
    await shot(p, 'room')
    await click(p, '结束会议')
    await p.getByText('审核发布').waitFor({ timeout: 120000 })
    await p.locator('audio').waitFor({ state: 'attached' })
    await p.waitForFunction(() => document.querySelector('audio')?.duration > 0)
    await p.locator('audio').evaluate((a) => a.play())
    await p.waitForFunction(() => document.querySelector('audio')?.currentTime > 0.1)
    await other.close()
    console.log('OK 2 browser rooms, fake audio + video, note, recording, post-meeting review')
  }
  assert.deepEqual(errors, [])
  await browser.close()
  server.close()
  process.exit(0)
} catch (e) {
  console.error(e.message)
  if (p) {
    await shot(p, 'failure')
    console.log((await p.locator('body').innerText()).slice(-500))
  }
  await browser.close()
  process.exit(1)
}
