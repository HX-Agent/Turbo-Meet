import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

// Migration names are part of the deployment contract. Keep the numeric
// prefix at least three digits so a lexicographic listing cannot accidentally reorder
// versions, and require a descriptive suffix for reviewability.
const namePattern = /^(\d{3,})_[a-z][a-z0-9_-]*\.sql$/
const defaultDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations')

export function migrationFiles(directory = defaultDirectory) {
  const sqlNames = fs.readdirSync(directory).filter((name) => name.toLowerCase().endsWith('.sql'))
  const invalid = sqlNames.filter((name) => !namePattern.test(name))
  if (invalid.length) throw Error('数据库迁移文件名不合规：' + invalid.join('、'))
  const files = sqlNames
    .sort((a, b) => Number(namePattern.exec(a)[1]) - Number(namePattern.exec(b)[1]))
    .map((name) => {
      const sql = fs.readFileSync(path.join(directory, name), 'utf8').replaceAll('\r\n', '\n')
      return { name, sql, digest: createHash('sha256').update(sql).digest('hex') }
    })
  const numbers = files.map((file) => Number(namePattern.exec(file.name)[1]))
  for (let index = 0; index < numbers.length; index++) {
    if (numbers[index] !== index + 1) throw Error('数据库迁移编号不连续：' + files[index].name)
  }
  return files
}

export const latestMigration = (directory) => migrationFiles(directory).at(-1)?.name || ''

export async function verifyAppliedMigrations(db, directory) {
  const files = migrationFiles(directory)
  const rows = await db.prepare('SELECT name,digest FROM schema_migrations ORDER BY name').all()
  const applied = new Map(rows.map((row) => [row.name, row.digest]))
  for (const file of files) {
    if (applied.get(file.name) !== file.digest)
      throw Error('数据库迁移缺失或摘要不一致：' + file.name)
  }
  for (const name of applied.keys()) if (!files.some((file) => file.name === name)) throw Error('数据库存在未知迁移：' + name)
  return { latest: files.at(-1)?.name || '', count: files.length }
}
