import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { adapter } from '../server/loopback.js'

const base = 'http://127.0.0.1:3865'
const dir = path.resolve('private-data/internet')
const pidFile = path.join(dir, 'run.pid')
const invitation = path.join(dir, '首次试会邀请.txt')
const show = (url) => {
  if (!process.argv.includes('--headless'))
    spawn('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
}
const compose = (...args) =>
  spawnSync('docker', ['compose', '-f', 'compose.internet.yaml', '-p', 'ameet-internet', ...args], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 90000,
  })
const existing = await fetch(base + '/api/health', { signal: AbortSignal.timeout(2200) })
  .then((r) => r.json())
  .catch(() => null)
if (existing && (!existing.trial || existing.service !== 'AMeet')) throw Error('本机端口 3865 已被占用')
if (process.argv.includes('--stop')) {
  if (existing) {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    if (!Number.isInteger(pid) || pid < 1) throw Error('试会进程信息异常')
    fs.writeFileSync(path.join(dir, 'stop-' + pid), '')
    for (let i = 0; i < 30 && fs.existsSync(pidFile); i++) await wait(200)
    if (fs.existsSync(pidFile)) throw Error('请先结束试会并等待资料整理完毕')
    for (let i = 0; i < 60; i++) {
      try {
        process.kill(pid, 0)
      } catch {
        break
      }
      await wait(250)
    }
  }
  console.log('互联网试会已停止。')
  process.exit(0)
}
if (existing) {
  if (!existing.online) console.warn('公网入口已断开，请结束会议、停止并重新启动互联网试会。')
  show(base)
  process.exit(0)
}
Object.assign(process.env, {
  HOST: '127.0.0.1',
  PORT: '3865',
  BASE_URL: base,
  DATA_DIR: dir,
  AMEET_INTERNET_TRIAL: '1',
  DEMO: 'false',
  LLM_URL: '',
  TASK_API: '',
  WEBHOOK_URL: '',
  AMEET_ICE: adapter || '127.0.0.1',
  LIVEKIT_URL: 'ws://127.0.0.1:7980',
  LIVEKIT_KEY: 'trial' + randomBytes(8).toString('hex'),
  LIVEKIT_SECRET: randomBytes(32).toString('hex'),
})
const { guestServer } = await import('../server/internet.js')
const { openTunnel } = await import('./tunnel.js')
const { service } = await import('../server/live.js')
const { db, people, atomic } = await import('../server/db.js')
const { seed } = await import('../server/domain.js')
const { reserveTrial } = await import('../server/api.js')
const gateway = guestServer()
let tunnel,
  started = false
const lock = path.join(dir, 'starting.pid')
if (fs.existsSync(lock)) {
  const other = Number(fs.readFileSync(lock, 'utf8'))
  let running = false
  try {
    if (other > 0) {
      process.kill(other, 0)
      running = true
    }
  } catch {}
  if (running) throw Error('正在启动试会，请稍候。')
  fs.unlinkSync(lock)
}
fs.writeFileSync(lock, String(process.pid), { flag: 'wx' })
process.once('exit', () => {
  if (tunnel) tunnel.stop()
  if (started) compose('down', '--timeout', '3')
  if (fs.existsSync(lock)) fs.unlinkSync(lock)
})
process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
try {
  await atomic(seed)
  console.log('正在启动独立音视频服务和临时 HTTPS 入口…')
  if (compose('up', '-d').status !== 0) throw Error('请确认 Docker Desktop 已启动')
  started = true
  for (let n = 0; n < 12; n++) {
    try {
      await service().listRooms()
      break
    } catch {
      if (n === 11) throw Error('试会音视频服务未就绪')
      await wait(1000)
    }
  }
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  for (let retry = 0; retry < 3; retry++) {
    try {
      tunnel = await openTunnel(gateway.address().port, 'ameet-guest')
      break
    } catch (e) {
      if (!e.message.includes('限流') || retry === 2) throw e
      console.log('临时域名申请被限流，等待 65 秒后重试…')
      await wait(65000)
    }
  }
  const { server } = await import('../server/main.js')
  if (!server.listening) await once(server, 'listening')
  let target = base
  if (!(await people()).length && process.argv.includes('--prepare')) {
    const reserved = await reserveTrial()
    target = reserved.host
    fs.writeFileSync(invitation, reserved.guest + '\r\n', { mode: 0o600 })
    console.log('已准备首次试会。主持端地址 ' + target)
  }
  console.log('请保持本机联网。使用 stop-internet.cmd 结束临时服务。')
  show(target)
} catch (e) {
  console.error('互联网试会启动失败：' + e.message)
  gateway.closeGuests()
  try {
    db.close()
  } catch {}
  process.exit(1)
}
