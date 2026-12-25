import { cfg } from '../server/config.ts'
try {
  const r = await fetch('http://127.0.0.1:' + cfg.port + '/api/health', {
    signal: AbortSignal.timeout(1200),
  })
  if ((await r.json()).service !== 'AMeet') throw Error()
  console.log('AMeet 已启动 · ' + cfg.base)
} catch {
  process.exitCode = 1
}
