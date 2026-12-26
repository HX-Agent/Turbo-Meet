import fs from 'node:fs'
import { Client } from 'pg'
import { migrationFiles } from '../../server/migrations.js'
const read = (key) => fs.readFileSync(process.env[key + '_FILE'], 'utf8').trim()
const c = new Client(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : { password: read('PGPASSWORD') },
)
await c.connect()
try {
  await c.query('BEGIN')
  await c.query('SELECT pg_advisory_xact_lock(386017)')
  const password = read('APP_PASSWORD')
  if (!/^[a-zA-Z0-9_-]{40,}$/.test(password)) throw Error('APP_PASSWORD_FILE 必须使用随机生成的密钥')
  if (!(await c.query("SELECT 1 FROM pg_roles WHERE rolname='ameet_app'")).rowCount) {
    await c.query(
      "CREATE ROLE ameet_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '" + password + "'",
    )
  }
  await c.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz DEFAULT now())',
  )
  for (const file of migrationFiles()) {
    const prior = (await c.query('SELECT digest FROM schema_migrations WHERE name=$1', [file.name])).rows[0]
    if (prior) {
      if (prior.digest !== file.digest) throw Error('已应用的迁移发生变化 ' + file.name)
      continue
    }
    await c.query(file.sql)
    await c.query('INSERT INTO schema_migrations(name,digest) VALUES($1,$2)', [file.name, file.digest])
    console.log('已应用', file.name)
  }
  await c.query('COMMIT')
} catch (e) {
  await c.query('ROLLBACK')
  console.error('迁移失败', e.code || e.name, e.position || '')
  process.exitCode = 1
} finally {
  await c.end()
}
