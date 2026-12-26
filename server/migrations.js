import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const namePattern = /^(\d+)[^/]*\.sql$/

export function migrationFiles(directory = path.resolve('migrations')) {
  const files = fs
    .readdirSync(directory)
    .filter((name) => namePattern.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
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
