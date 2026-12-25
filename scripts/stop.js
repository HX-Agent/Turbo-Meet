import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnSync } from 'node:child_process'
import { cfg } from '../server/config.ts'
const pid = path.join(cfg.dir, 'run.pid')
let online = false
try {
  const r = await fetch('http://127.0.0.1:' + cfg.port + '/api/health', {
    signal: AbortSignal.timeout(2000),
  })
  online = (await r.json()).service === 'AMeet'
} catch {}
if (online) {
  const n = Number(fs.readFileSync(pid, 'utf8'))
  if (!Number.isInteger(n) || n < 1) throw Error('运行状态异常')
  fs.writeFileSync(path.join(cfg.dir, 'stop-' + n), '')
  for (let i = 0; i < 25 && fs.existsSync(pid); i++) await delay(200)
  if (fs.existsSync(pid)) {
    console.error('服务仍在运行，请先结束会议并等待处理完成。')
    process.exit(1)
  }
}
if (cfg.lk === 'ws://127.0.0.1:7880')
  spawnSync('docker', ['compose', 'stop', 'livekit'], { stdio: 'inherit', windowsHide: true })
console.log('AMeet 本机业务服务已停止。')
