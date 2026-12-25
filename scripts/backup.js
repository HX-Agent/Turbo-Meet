import { backup } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { media } from '../server/config.ts'
import { db, all } from '../server/db.js'
if (all('meeting').some((m) => ['processing', 'live'].includes(m.status)))
  throw Error('有运行中的会议或转写，请等待结束后再备份')
const dest = path.resolve('backups', new Date().toISOString().replace(/[:.]/g, '-'))
fs.mkdirSync(dest, { recursive: true })
await backup(db, path.join(dest, 'ameet.sqlite'))
fs.cpSync(media, path.join(dest, 'media'), { recursive: true })
console.log('已备份数据库与媒体到', dest, '请妥善保护，不含 .env。')
