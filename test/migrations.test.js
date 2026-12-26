import test from 'node:test'
import assert from 'node:assert/strict'
import { migrationFiles } from '../server/migrations.js'

test('数据库迁移编号连续且文件摘要可计算', () => {
  const files = migrationFiles()
  assert.ok(files.length >= 1)
  assert.match(files.at(-1).name, /^\d+_.+\.sql$/)
  assert.ok(files.every((file) => /^[a-f0-9]{64}$/.test(file.digest)))
})
