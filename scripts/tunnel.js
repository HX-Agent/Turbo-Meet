import { spawn, spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { cfg } from '../server/config.ts'

const image = 'cloudflare/cloudflared@sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254'
const run = promisify(execFile)

// On Windows the browser may use a managed proxy and different DNS from Node.
async function checkPublic(origin) {
  const url = origin + '/ready'
  try {
    const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4500) })
    if (r.ok && (await r.text()) === 'AMeet guest gateway') return true
  } catch {}
  if (process.platform !== 'win32') return false
  try {
    const { stdout } = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop'; $r=Invoke-WebRequest -Uri $env:AMEET_CHECK_URL -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 8; if ($r.StatusCode -eq 200) { [Console]::Write([string]$r.Content) }",
      ],
      { windowsHide: true, env: { ...process.env, AMEET_CHECK_URL: url }, timeout: 12000 },
    )
    return stdout.trim() === 'AMeet guest gateway'
  } catch {
    return false
  }
}

export async function openTunnel(port, label) {
  if (!cfg.trial || cfg.demo || port === cfg.port || !Number.isInteger(port) || port < 1024)
    throw Error('访客入口配置错误')
  cfg.guestOrigin = ''
  const name = label + '-' + process.pid
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      name,
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      image,
      'tunnel',
      '--no-autoupdate',
      '--protocol',
      'http2',
      '--url',
      'http://host.docker.internal:' + port,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let origin = '',
    registered = false,
    limit = false,
    ended = false
  const read = (chunk) => {
    const line = chunk.toString()
    if (!origin) origin = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0] || ''
    if (line.includes('Registered tunnel connection')) registered = true
    if (line.includes('status 429')) limit = true
  }
  child.stdout.on('data', read)
  child.stderr.on('data', read)
  const stop = () => {
    process.off('exit', stop)
    if (cfg.guestOrigin === origin) cfg.guestOrigin = ''
    if (ended) return
    ended = true
    spawnSync('docker', ['stop', '--timeout', '2', name], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 12000,
    })
  }
  const lost = () => {
    if (!ended && cfg.guestOrigin && cfg.guestOrigin === origin)
      console.warn('临时入口已断开，请结束试会并重新启动。')
    ended = true
    stop()
  }
  child.on('error', lost)
  child.on('close', lost)
  process.once('exit', stop)
  const deadline = Date.now() + 80000
  while (!ended && Date.now() < deadline) {
    if (origin && registered) {
      cfg.guestOrigin = origin
      if ((await checkPublic(origin)) && !ended) {
        console.log('临时 HTTPS 访客入口已验证')
        return { stop }
      }
    }
    await wait(2000)
  }
  stop()
  throw Error(
    limit ? 'Cloudflare 临时地址申请被限流，稍后可重试' : '无法验证公网入口，请检查 Docker 和网络连接',
  )
}
