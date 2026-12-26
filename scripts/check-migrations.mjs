import { migrationFiles } from '../server/migrations.js'

const files = migrationFiles()
console.log(`数据库迁移连续，共 ${files.length} 个，当前版本 ${files.at(-1)?.name || '无'}`)
