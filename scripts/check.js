import { cfg, hasASR, hasLK, hasLLM, localAI } from '../server/config.ts'
import { diarizationStatus } from '../server/diarization.ts'
import { RoomServiceClient } from 'livekit-server-sdk'
import fs from 'node:fs'
const check = (name, v, required = true) => {
  console.log(v ? '[OK]' : '[--]', name)
  if (!v && required) process.exitCode = 1
}
check('前端生产构建', fs.existsSync('dist/index.html'))
check('中文转写模型', hasASR())
check(localAI() ? '本机纪要模型' : '外部模型配置', hasLLM(), false)
check('共享麦说话人分离模型', diarizationStatus().available, false)
try {
  const r = await fetch('http://127.0.0.1:' + cfg.port + '/api/health', {
    signal: AbortSignal.timeout(3000),
  })
  check('业务服务 ' + cfg.base, (await r.json()).service === 'AMeet')
} catch {
  check('业务服务', false)
}
try {
  if (!hasLK()) throw Error()
  const s = new RoomServiceClient(cfg.lk.replace(/^ws/, 'http'), cfg.key, cfg.secret)
  await s.listRooms()
  check('LiveKit 管理接口', true)
} catch {
  check('LiveKit 管理接口', false)
}
console.log('接口可用性检查不验证实际媒体传输或模型输出。')
