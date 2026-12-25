import { cfg, hasASR, localAI } from '../server/config.ts'
import { spawnSync } from 'node:child_process'
if (cfg.lk === 'ws://127.0.0.1:7880') {
  const result = spawnSync(process.execPath, ['scripts/media.js'], {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.status !== 0)
    console.warn('LiveKit 未启动，请先启动 Docker Desktop。可继续使用导入和会议管理。')
}
console.log(
  '本机中文转写',
  hasASR() ? '已就绪' : '未安装',
  '· 本机纪要模型',
  localAI() ? '已就绪' : '未启用',
)
await import('../server/main.js')
