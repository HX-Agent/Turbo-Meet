// Shared browser fixture. On the guest PC, use only a fixed set of test steps over SSH stdio.
import { chromium } from 'playwright-core'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

export const base = 'https://192.168.100.122:8443'
export const describeError = (e) =>
  String(e.message)
    .split('\n')[0]
    .replace(/https?:\S+/g, '[url]')
    .slice(0, 160)
export async function openClient(pin) {
  assert.match(pin, /^[\w+/]{43}=$/)
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    args: [
      '--no-proxy-server',
      '--ignore-certificate-errors-spki-list=' + pin,
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--mute-audio',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    ],
  })
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    p.setDefaultTimeout(20000)
    await p.addInitScript(() => {
      const pcs = []
      window.RTCPeerConnection = class extends window.RTCPeerConnection {
        constructor(...args) {
          super(...args)
          pcs.push(this)
        }
      }
      window.readRTC = async () => {
        const inbound = [],
          paths = []
        for (const pc of pcs) {
          if (pc.connectionState !== 'connected') continue
          const stats = await pc.getStats()
          stats.forEach((x) => {
            if (x.type === 'transport' && x.selectedCandidatePairId) {
              const pair = stats.get(x.selectedCandidatePairId)
              const remote = stats.get(pair?.remoteCandidateId)
              paths.push({
                protocol: remote?.protocol,
                port: remote?.port,
                rttMs:
                  pair?.currentRoundTripTime == null ? null : Math.round(pair.currentRoundTripTime * 1000),
              })
            }
            if (x.type === 'inbound-rtp')
              inbound.push({
                ssrc: x.ssrc,
                kind: x.kind,
                frames: x.framesDecoded,
                samples: x.totalSamplesReceived,
                energy: x.totalAudioEnergy,
                bytes: x.bytesReceived,
                packets: x.packetsReceived,
                lost: x.packetsLost,
              })
          })
        }
        return { inbound, paths }
      }
      // Never expose the actual desktop. Publish an animated test card as a screen track.
      if (navigator.mediaDevices)
        navigator.mediaDevices.getDisplayMedia = async () => {
          const c = document.createElement('canvas')
          c.width = 960
          c.height = 540
          const ctx = c.getContext('2d')
          let n = 0
          function paint() {
            ctx.fillStyle = '#123c63'
            ctx.fillRect(0, 0, c.width, c.height)
            ctx.fillStyle = '#92fbcb'
            ctx.fillRect((n++ * 12) % 800, 320, 150, 15)
            ctx.font = '52px sans-serif'
            ctx.fillText('AMeet LAN  /  ' + n, 120, 250)
          }
          paint()
          const stream = c.captureStream(10)
          const timer = setInterval(() => (stream.active ? paint() : clearInterval(timer)), 100)
          return stream
        }
    })
    await p.goto(base, { waitUntil: 'domcontentloaded' })
    await p.locator('[name=uid]').waitFor()
    const devices = await p.evaluate(async () => {
      if (!isSecureContext) throw Error('insecure origin')
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
      const tracks = s.getTracks()
      tracks.forEach((t) => t.stop())
      return tracks.map((t) => t.label)
    })
    assert.ok(
      devices.length === 2 && devices.every((name) => /fake/i.test(name)),
      'expected synthetic devices',
    )
    return { browser, p }
  } catch (e) {
    await browser.close()
    throw e
  }
}
export const read = (p) => p.evaluate(() => window.readRTC())
export async function startAV(p) {
  await p.locator('.lk-control-bar').waitFor()
  await p.locator('.rtcStatus').waitFor({ state: 'hidden' })
  for (const kind of ['microphone', 'camera']) {
    await p
      .locator('button[data-lk-source=' + kind + ']')
      .first()
      .click()
    await p
      .getByText(kind === 'camera' ? '关闭视频' : '静音', { exact: true })
      .first()
      .waitFor()
  }
}
export async function mediaReady(p, videoCount = 1) {
  const until = Date.now() + 25000
  while (Date.now() < until) {
    const { inbound } = await read(p)
    if (
      inbound.some((x) => x.kind === 'audio' && x.samples > 16000 && x.energy > 0) &&
      inbound.filter((x) => x.kind === 'video' && x.frames > 5).length >= videoCount
    )
      return
    await delay(300)
  }
  throw Error('No active inbound audio or video (required video tracks ' + videoCount + ')')
}
async function verifyCard(p) {
  const until = Date.now() + 15000
  const positions = new Set()
  let frame
  while (Date.now() < until) {
    frame = await p.evaluate(() => {
      const v = document.querySelector('.spotlight video')
      if (!v?.videoWidth) return null
      const c = document.createElement('canvas')
      c.width = 240
      c.height = 135
      const ctx = c.getContext('2d')
      ctx.drawImage(v, 0, 0, 240, 135)
      const row = ctx.getImageData(0, 82, 240, 1).data
      let left = -1,
        count = 0
      for (let x = 0; x < 240; x++) {
        if (row[x * 4 + 1] > 200 && row[x * 4 + 2] > 140 && row[x * 4] < 200) {
          if (left < 0) left = x
          count++
        }
      }
      return { width: v.videoWidth, height: v.videoHeight, left, count }
    })
    if (frame && frame.count >= 30 && frame.count < 45) positions.add(frame.left)
    if (positions.size >= 4) return { width: frame.width, height: frame.height, positions: [...positions] }
    await delay(300)
  }
  throw Error('Missing moving card: ' + JSON.stringify(frame))
}
export async function chat(p, text) {
  if (!(await p.locator('.liveChat').isVisible())) await p.getByTitle('聊天', { exact: true }).click()
  await p.locator('.liveChat [name=content]').fill(text)
  await p.getByRole('button', { name: '发送', exact: true }).click()
}
export async function receive(p, text) {
  await p.locator('.chatScroll p').filter({ hasText: text }).waitFor()
}
async function guest() {
  let browser, p
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const timer = setTimeout(() => {
    lines.close()
    browser?.close().finally(() => process.exit(1))
  }, 180000)
  try {
    for await (const line of lines) {
      const { step, arg } = JSON.parse(line)
      let data = true
      try {
        switch (step) {
          case 'open':
            ;({ browser, p } = await openClient(arg))
            data = browser.version()
            break
          case 'wait':
            assert.ok(arg.startsWith(base + '/#/guest/'))
            await p.goto(arg)
            await p.getByText('等待主持人开始', { exact: true }).waitFor()
            await p.fill('[name=name]', '双机测试访客')
            break
          case 'join':
            await p.getByRole('button', { name: '加入会议', exact: true }).click()
            await startAV(p)
            break
          case 'media':
            await mediaReady(p, arg)
            break
          case 'card':
            data = await verifyCard(p)
            break
          case 'unmute': {
            const mic = p.locator('button[data-lk-source=microphone]').first()
            await mic.getByText('麦克风', { exact: true }).waitFor()
            await mic.click()
            await mic.getByText('静音', { exact: true }).waitFor()
            break
          }
          case 'read':
            data = await read(p)
            break
          case 'chat':
            await p.getByTitle('聊天', { exact: true }).click()
            await receive(p, 'ping-' + arg)
            await chat(p, 'pong-' + arg)
            break
          case 'ended':
            await p.locator('.lk-control-bar').waitFor({ state: 'detached' })
            break
          case 'close':
            return
          default:
            throw Error('Unknown step')
        }
        console.log(JSON.stringify({ step, data }))
      } catch (e) {
        console.log(
          JSON.stringify({
            step,
            error: describeError(e),
            stats: p ? await read(p).catch(() => null) : null,
          }),
        )
      }
    }
  } finally {
    clearTimeout(timer)
    lines.close()
    await browser?.close()
  }
}
if (process.argv[2] === '--guest') await guest()
