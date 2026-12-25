import { cfg } from '../server/config.js'
import { spawn } from 'node:child_process'

const local = 'http://127.0.0.1:' + cfg.port
for (let n = 0; n < 45; n++) {
  try {
    const r = await fetch(local + '/api/health', { signal: AbortSignal.timeout(1200) })
    if ((await r.json()).service === 'AMeet') {
      spawn('explorer.exe', [local], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      break
    }
  } catch {}
  await delay(1000)
}
