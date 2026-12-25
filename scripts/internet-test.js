import { chromium } from 'playwright-core'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const base = 'http://127.0.0.1:3867'
Object.assign(process.env, {
  AMEET_INTERNET_TRIAL: '1',
  DEMO: 'false',
  HOST: '127.0.0.1',
  PORT: '3867',
  BASE_URL: base,
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/trial-')),
  LLM_URL: '',
  TASK_API: '',
  WEBHOOK_URL: '',
})
const { app, reserveTrial } = await import('../server/api.js')
const { cfg } = await import('../server/config.js')
const { seed } = await import('../server/domain.js')
const { guestServer } = await import('../server/internet.js')
const { service, close } = await import('../server/live.js')
const { get } = await import('../server/db.js')
await seed()
const server = app.listen(3867, '127.0.0.1')
const gateway = guestServer().listen(0, '127.0.0.1')
await once(gateway, 'listening')
cfg.guestOrigin = 'http://127.0.0.1:' + gateway.address().port
let tunnel, mid, browser
try {
  if (process.argv.includes('--public')) {
    const { openTunnel } = await import('./tunnel.js')
    tunnel = await openTunnel(gateway.address().port, 'ameet-trial-test')
  }
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + path.resolve('.cache/test-video.y4m'),
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--no-first-run',
    ],
  })
  const host = await browser.newPage({ viewport: { width: 1380, height: 900 } })
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await guest.addInitScript(() => {
    const play = AudioBufferSourceNode.prototype.start
    window.audible = 0
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (
        this.context.state === 'running' &&
        this.buffer?.getChannelData(0).some((sample) => Math.abs(sample) > 0.0025)
      )
        window.audible++
      return play.apply(this, args)
    }
  })
  for (const p of [host, guest]) {
    p.on('pageerror', (e) => console.log('page error', e.message.slice(0, 140)))
    p.on('console', (e) => {
      if (e.type() === 'error') console.log('client', e.text().split('?')[0].slice(0, 110))
    })
    p.on('dialog', (d) => d.accept())
    p.setDefaultTimeout(22000)
  }
  const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click()
  const admin = { id: 'host', name: '试会主持人', pass: randomUUID() }
  const reserved = await reserveTrial()
  await guest.goto(reserved.guest)
  await guest.getByText('等待主持人开始', { exact: true }).waitFor()
  await host.goto(reserved.host)
  for (const key of ['id', 'name', 'pass']) await host.locator('input[name=' + key + ']').fill(admin[key])
  await click(host, '创建管理员')
  await host.getByRole('button', { name: '开始会议', exact: true }).waitFor()
  assert.equal(get('meeting', reserved.host.split('/').at(-1)).host, admin.id)
  console.log('OK first waiting room, local setup and host claim')
  const meeting = await host.request.post(base + '/api/meetings', {
    data: { title: '远程通话测试', record: true },
  })
  mid = (await meeting.json()).id
  assert.ok(mid)
  await host.goto(base + '/#/meeting/' + mid)
  await click(host, '邀请成员')
  await click(host, '生成公网访客链接')
  const link = await host.locator('.copy input').inputValue()
  assert.ok(link.startsWith(cfg.guestOrigin + '/#/guest/'))
  await host.keyboard.press('Escape')
  await guest.goto('about:blank')
  const response = await guest.goto(link)
  assert.equal(response.status(), 200)
  await guest.getByText('等待主持人开始', { exact: true }).waitFor()
  assert.equal(await guest.evaluate(async () => (await fetch('/api/workspace')).status), 404)
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.screenshot({ path: '.cache/internet-lobby.png' })
  console.log('OK isolated guest lobby, waiting, mobile fit')
  await host.locator('label.check input').check()
  await click(host, '开始会议')
  await host.locator('.lk-control-bar').waitFor()
  await guest.locator('#name').fill('访客测试')
  await guest.locator('#consent').check()
  await click(guest, '加入会议')
  await guest.locator('#call').waitFor()
  await host.getByText('访客测试（访客）', { exact: true }).first().waitFor()
  console.log('OK guest joined local LiveKit')
  await host.locator('button[data-lk-source=microphone]').first().click()
  await host.locator('button[data-lk-source=camera]').first().click()
  await click(guest, '开启麦克风')
  await click(guest, '开启摄像头')
  await guest.waitForFunction(() => document.querySelector('figure img')?.naturalWidth > 0)
  await host.waitForFunction(
    () =>
      [...document.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && v.currentTime > 1).length >=
      2,
  )
  console.log('OK video in both directions')
  await guest.waitForFunction(() => window.audible >= 3)
  console.log('OK guest audio playback received non-silent samples')
  await guest.waitForTimeout(3200)
  const files = get('meeting', mid).media
  const audible = files.filter((file) => {
    const samples = fs.readFileSync(path.join(cfg.dir, 'media', file.id + '.wav'))
    for (let i = 48; i + 1 < samples.length; i += 2) if (Math.abs(samples.readInt16LE(i)) > 80) return true
    return false
  })
  assert.ok(
    audible.some((f) => f.uid.startsWith('guest-')) && audible.some((f) => f.uid === 'host'),
    'two non-silent recordings',
  )
  await guest.screenshot({ path: '.cache/internet-call.png' })
  console.log('OK recorded two separate non-silent audio tracks')
  await click(guest, '关闭摄像头')
  await click(guest, '关闭麦克风')
  await click(guest, '离开')
  await guest.locator('#lobby').waitFor()
  await host.request.post(base + '/api/meetings/' + mid + '/guest', { data: { revoke: true } })
  await guest.reload()
  await guest.getByText(/邀请已失效/).waitFor()
  await click(host, '结束会议')
  await host.locator('.stage').waitFor({ state: 'detached' })
  console.log('OK revoke, leave and end')
} catch (e) {
  console.error(e.message.split('#/guest/')[0].slice(0, 420))
  if (browser)
    for (const [i, p] of browser.contexts().entries()) {
      await p
        .pages()[0]
        ?.screenshot({ path: '.cache/internet-error-' + i + '.png', timeout: 2500 })
        .catch(() => {})
    }
  process.exitCode = 1
} finally {
  if (mid && (await service().listRooms([mid])).length) await close(mid).catch(() => {})
  await browser?.close()
  gateway.closeGuests()
  server.close()
  tunnel?.stop()
  process.exit(process.exitCode || 0)
}
