import { existsSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
if (!existsSync('.env')) {
  const random = (n) => randomBytes(n).toString('hex')
  writeFileSync(
    '.env',
    [
      '# AMeet · 本机体验配置。切勿对外共享此文件。',
      'HOST=127.0.0.1',
      'PORT=3860',
      'BASE_URL=http://127.0.0.1:3860',
      'DEMO=true',
      'LIVEKIT_URL=ws://127.0.0.1:7880',
      'LIVEKIT_KEY=am' + random(8),
      'LIVEKIT_SECRET=' + random(32),
      'RETENTION_DAYS=30',
      'DATA_DIR=data',
      'ASR_MODEL_DIR=models',
      'LLM_URL=',
      'LLM_MODEL=',
      'LLM_KEY=',
      'WEBHOOK_URL=',
      'WEBHOOK_SECRET=',
      'TASK_API=',
      'TASK_TOKEN=',
      '',
    ].join('\n'),
    { mode: 0o600, flag: 'wx' },
  )
  console.log('已生成本机配置 .env')
}
