import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { migrationFiles } from '../server/migrations.js'

test('数据库迁移编号连续且文件摘要可计算', () => {
  const files = migrationFiles()
  assert.ok(files.length >= 1)
  assert.match(files.at(-1).name, /^\d+_.+\.sql$/)
  assert.ok(files.every((file) => /^[a-f0-9]{64}$/.test(file.digest)))
})

test('数据库迁移拒绝未命名的 SQL 文件', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ameet-migrations-'))
  try {
    fs.writeFileSync(path.join(directory, '001_pilot.sql'), 'SELECT 1;\n')
    fs.writeFileSync(path.join(directory, 'notes.sql'), '-- 临时文件\n')
    assert.throws(() => migrationFiles(directory), /数据库迁移文件名不合规：notes\.sql/)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('数据库迁移按数字版本排序并要求连续编号', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ameet-migrations-'))
  try {
    fs.writeFileSync(path.join(directory, '002_attendance.sql'), 'SELECT 2;\n')
    fs.writeFileSync(path.join(directory, '001_pilot.sql'), 'SELECT 1;\n')
    assert.deepEqual(
      migrationFiles(directory).map((file) => file.name),
      ['001_pilot.sql', '002_attendance.sql'],
    )
    fs.renameSync(path.join(directory, '002_attendance.sql'), path.join(directory, '003_attendance.sql'))
    assert.throws(() => migrationFiles(directory), /数据库迁移编号不连续：003_attendance\.sql/)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
