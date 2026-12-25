// Runs against the existing isolated ameet-check fixture. See docs/AMeet-双机联调.md.
import fs from 'node:fs'
import os from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import https from 'node:https'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { base, openClient, mediaReady, read, startAV, chat, receive, describeError } from './dual-peer.mjs'

const root = 'D:/AMeet-Server-Test'
const peer = 'ameettest@192.168.100.64'
const sshDir = os.homedir().replaceAll('\\', '/') + '/.ssh/ameet_test_pc_'
const flags = [
  '-F',
  'NUL',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'UserKnownHostsFile=' + sshDir + 'known_hosts',
  '-o',
  'GlobalKnownHostsFile=NUL',
  '-o',
  'IdentitiesOnly=yes',
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=8',
  '-o',
  'HostKeyAlgorithms=ssh-ed25519',
  '-i',
  sshDir + 'ed25519',
]
const stamp = randomBytes(6).toString('hex')
async function pinLeaf() {
  const ca = fs.readFileSync(root + '/config/ca.crt')
  return new Promise((resolve, reject) => {
    const req = https.get(base + '/api/session', { ca, agent: false, timeout: 8000 }, (res) => {
      res.resume()
      if (res.statusCode !== 200) return reject(Error('test service unavailable'))
      resolve(
        createHash('sha256')
          .update(res.socket.getPeerX509Certificate().publicKey.export({ type: 'spki', format: 'der' }))
          .digest('base64'),
      )
    })
    req.on('error', reject).on('timeout', () => req.destroy(Error('test service timeout')))
  })
}
function launchGuest() {
  execFileSync('scp.exe', [...flags, 'test/dual-peer.mjs', peer + ':AMeet-test/dual-peer.mjs'], {
    windowsHide: true,
    timeout: 20000,
    stdio: 'pipe',
  })
  const proc = spawn('ssh.exe', [...flags, '-T', peer, 'cd AMeet-test && node.exe dual-peer.mjs --guest'], {
    windowsHide: true,
  })
  const exit = new Promise((resolve) => {
    proc.once('exit', resolve)
    proc.once('error', () => resolve(-1))
  })
  const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
  proc.stderr.on('data', (buf) => {
    if (!buf.toString().includes('close - IO is still pending'))
      console.error(
        'Guest SSH:',
        buf
          .toString()
          .replace(/https?:\S+/g, '[url]')
          .slice(0, 180),
      )
  })
  proc.stdin.on('error', () => {})
  async function call(step, arg) {
    proc.stdin.write(JSON.stringify({ step, arg }) + '\n')
    let timer
    try {
      const reply = await Promise.race([
        lines.next(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('guest timeout ' + step)), 48000)
        }),
      ])
      if (reply.done) throw Error('SSH guest exited at ' + step)
      const msg = JSON.parse(reply.value)
      assert.equal(msg.step, step)
      if (msg.error) {
        console.error('guest stats', msg.stats)
        throw Error('guest ' + step + ' ' + msg.error)
      }
      return msg.data
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    call,
    close: async () => {
      proc.stdin.end('{"step":"close"}\n')
      const t = setTimeout(() => proc.kill(), 6000)
      await exit
      clearTimeout(t)
    },
  }
}
async function api(p, url, data) {
  const [status, out] = await p.evaluate(
    async ({ url, data }) => {
      const r = await fetch('/api/' + url, {
        method: data ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      return [r.status, await r.json()]
    },
    { url, data },
  )
  if (status !== 200) throw Error('API ' + url.split('/').at(-1) + ' HTTP ' + status)
  return out
}
function checkFlow(a, b) {
  const delta = { paths: b.paths }
  for (const kind of ['audio', 'video']) {
    const end = b.inbound.find((x) => x.kind === kind)
    const start = a.inbound.find((x) => x.kind === kind && x.ssrc === end?.ssrc)
    assert.ok(start && end, 'missing ' + kind)
    const measure = kind === 'audio' ? 'samples' : 'frames'
    delta[kind] = {
      [measure]: end[measure] - start[measure],
      bytes: end.bytes - start.bytes,
      packets: end.packets - start.packets,
      lost: end.lost - start.lost,
    }
    if (kind === 'audio') {
      delta.audio.energy = end.energy - start.energy
      assert.ok(delta.audio.energy > 0, 'silent audio')
    }
    assert.ok(
      delta[kind][measure] > (kind === 'audio' ? 16000 : 5) && delta[kind].bytes > 0,
      'no growth ' + kind,
    )
  }
  return delta
}
let browser,
  h,
  remote,
  key,
  stage = 'preflight'
const result = { run: stamp, started: new Date().toISOString(), record: false, synthetic: true }
function step(s) {
  stage = s
  console.log(s)
}
try {
  const pin = await pinLeaf()
  remote = launchGuest()
  result.guestEdge = await remote.call('open', pin)
  ;({ browser, p: h } = await openClient(pin))
  result.hostEdge = browser.version()
  step('Login on isolated host')
  await h.fill('[name=uid]', 'pilot')
  await h.fill('[name=pass]', fs.readFileSync(root + '/secrets/check-only', 'utf8'))
  await h.getByRole('button', { name: '登录', exact: true }).click()
  await h.getByText('工作台', { exact: true }).first().waitFor()
  step('Create room and wait for guest')
  const { id, link } = await api(h, 'meetings', {
    title: '双机合成媒体测试 ' + stamp,
    project_id: 'dual-lan',
    participants: [],
    record: false,
    useAI: false,
    liveAI: false,
  })
  key = 'meetings/' + id
  const invitation = await api(h, key + '/guest', {})
  await remote.call('wait', invitation.link)
  await h.goto(link)
  await h.getByRole('button', { name: '开始会议', exact: true }).click()
  await h.locator('.lk-control-bar').waitFor()
  step('Start AV on both PCs')
  await Promise.all([startAV(h), remote.call('join')])
  await h.getByText('成员 · 2', { exact: true }).waitFor()
  result.participants = 2
  await api(h, key + '/guest', { revoke: true })
  step('Wait for decoded audio and video')
  await Promise.all([mediaReady(h), remote.call('media', 1)])
  const both = () => Promise.all([read(h), remote.call('read')])
  // Allow the initial stream switch to settle before comparing SSRC counters.
  await delay(1800)
  const first = await both()
  const begin = Date.now()
  await delay(6500)
  const last = await both()
  result.intervalMs = Date.now() - begin
  result.hostReceived = checkFlow(first[0], last[0])
  result.guestReceived = checkFlow(first[1], last[1])
  step('Two-way chat')
  await chat(h, 'ping-' + stamp)
  await remote.call('chat', stamp)
  await receive(h, 'pong-' + stamp)
  result.chat = true
  step('Share simulated test card')
  const share = h.locator('button[data-lk-source=screen_share]').first()
  await share.click()
  result.card = await remote.call('card')
  await remote.call('media', 2)
  result.shareFrames = (await remote.call('read')).inbound
    .filter((t) => t.kind === 'video' && t.frames > 5)
    .map((t) => t.frames)
  assert.ok(result.shareFrames.length >= 2, 'Two decoded video tracks expected')
  await share.click()
  step('Host mute and guest unmute')
  await h.locator('.roomSide button[title=静音]').click()
  await remote.call('unmute')
  const before = (await read(h)).inbound.find((x) => x.kind === 'audio')
  await delay(2400)
  const after = (await read(h)).inbound.find((x) => x.kind === 'audio')
  assert.ok(after?.energy > before?.energy, 'audio did not resume')
  result.muteAndResume = true
  step('End meeting')
  h.once('dialog', (d) => d.accept())
  await h.getByRole('button', { name: '结束会议', exact: true }).click()
  await remote.call('ended')
  await h.locator('.lk-control-bar').waitFor({ state: 'detached' })
  const detail = await api(h, key)
  assert.ok(!['scheduled', 'live'].includes(detail.status))
  assert.ok(!detail.record && !detail.media?.length)
  result.ended = true
  key = null
  fs.mkdirSync('.cache/dual-lan', { recursive: true })
  const report = '.cache/dual-lan/' + stamp + '.json'
  fs.writeFileSync(report, JSON.stringify(result, null, 2) + '\n')
  console.log('PASS', report)
  for (const [name, streams] of [
    ['Host', result.hostReceived],
    ['Guest', result.guestReceived],
  ]) {
    console.log(
      name,
      'received:',
      streams.audio.samples,
      'audio samples,',
      streams.video.frames,
      'frames,',
      streams.audio.lost + streams.video.lost,
      'net packets lost,',
      streams.paths.map((p) => p.protocol + ' ' + p.rttMs + ' ms RTT').join(', '),
    )
  }
} catch (e) {
  process.exitCode = 1
  console.error(
    'FAIL',
    stage,
    describeError(e),
    e.stack
      ?.split('\n')
      .find((s) => s.includes('dual-'))
      ?.slice(-94),
  )
  if (h) console.error('host stats', await read(h).catch(() => null))
} finally {
  if (key && h) {
    try {
      const state = (await api(h, key)).status
      if (['live', 'scheduled'].includes(state)) {
        await api(h, key + '/guest', { revoke: true }).catch(() => {})
        await api(h, key + (state === 'live' ? '/end' : '/cancel'), {})
      }
    } catch {
      console.error('Check cleanup of isolated test room ' + stamp)
      process.exitCode = 1
    }
  }
  if (h) await api(h, 'logout', {}).catch(() => {})
  await Promise.all([remote?.close(), browser?.close()])
}
