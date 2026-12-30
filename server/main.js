import { app, reconcile } from './api.js'
import { cfg } from './config.ts'
import { atomic, all, update, db, liveMeetings } from './db.js'
import fs from 'node:fs'
import path from 'node:path'
import { seed } from './domain.js'
import { pauseJobs, startJobs } from './jobs.js'
import { recoverAgents } from './agent.ts'
import { relay } from './loopback.js'
async function boot() {
  if (cfg.serverMode) {
    const applied = await db
      .prepare("SELECT 1 FROM schema_migrations WHERE name IN ('006_followups.sql', '007_task_delivery.sql') ORDER BY name DESC LIMIT 1")
      .get()
    if (!applied) throw Error('尚未应用数据库迁移')
  }
  await atomic(seed)
  for await (const m of liveMeetings())
    if (m.record) {
      m.recordError = '服务重启导致录音中断，请结束会议并检查已保存音轨'
      await update(m, false)
    }
  if (!cfg.serverMode) {
    const runFile = path.join(cfg.dir, 'run.pid')
    const stopFile = path.join(cfg.dir, 'stop-' + process.pid)
    fs.rmSync(stopFile, { force: true })
    fs.writeFileSync(runFile, String(process.pid))
    setInterval(async () => {
      if (!fs.existsSync(stopFile)) return
      fs.unlinkSync(stopFile)
      if (
        (await all('meeting')).some((m) => ['live', 'processing'].includes(m.status)) ||
        (await db.prepare("SELECT id FROM jobs WHERE state='running'").get())
      )
        return
      server.close()
      db.close()
      fs.unlinkSync(runFile)
      process.exit(0)
    }, 750).unref()
  }
  if (!cfg.serverMode && cfg.lk === 'ws://127.0.0.1:7880')
    for (const sock of relay()) sock.on('error', (e) => console.warn('本机媒体适配异常', e.code))
  if (cfg.trial && cfg.lk === 'ws://127.0.0.1:7980')
    for (const sock of relay(7981, 7982))
      sock.on('error', (e) => {
        console.error('试会音视频端口不可用', e.code)
        process.exit(1)
      })
  await startJobs()
  await recoverAgents()
  let checking = false
  setInterval(async () => {
    if (!checking) {
      checking = true
      try {
        await reconcile()
      } catch (e) {
        console.warn('房间核对延后', e.code)
      } finally {
        checking = false
      }
    }
  }, 5000).unref()
}
await boot()
export const server = app.listen(cfg.port, cfg.host, () => {
  console.log('AMeet · ' + cfg.base + ' · ' + (cfg.demo ? '本地体验' : '内部服务'))
})
if (cfg.serverMode) {
  const shutdown = async () => {
    pauseJobs()
    let closed = false
    server.close(() => {
      closed = true
    })
    const { finishRecordings } = await import('./live.js')
    await finishRecordings()
    const limit = Date.now() + 45000
    while (
      Date.now() < limit &&
      ((await db.prepare("SELECT 1 FROM jobs WHERE state='running'").get()) || !closed)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    await db.close()
    process.exit(0)
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
server.on('error', (e) => {
  console.error('启动失败', e.code)
  process.exit(1)
})
