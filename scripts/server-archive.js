import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Readable, Writable } from 'node:stream'
import { once } from 'node:events'
const [op, root, project = 'ameet-lan', folder] = process.argv.slice(2)
if (!['backup', 'restore'].includes(op) || !path.isAbsolute(root))
  throw Error('backup|restore ROOT PROJECT [ARCHIVE]')
const args = [
  'compose',
  '--env-file',
  path.join(root, 'config/server.env'),
  '-p',
  project,
  '-f',
  'compose.server.yaml',
]
const dc = (...a) => execFileSync('docker', [...args, ...a], { windowsHide: true, encoding: 'utf8' }).trim()
const pg = ['exec', '-T', 'postgres']
const sql = (q) =>
  dc(...pg, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'ameet', '-Atc', q)
const keyFile = path.join(root, 'secrets/backup.key')
const dir = folder
  ? path.resolve(folder)
  : path.join(root, 'backups', new Date().toISOString().replaceAll(':', '-'))
const media = path.join(root, 'media')
const saving = op === 'backup'
if (!saving && !folder) throw Error('请指定加密备份目录')
if (saving && !fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 })
const key = fs.readFileSync(keyFile)
const hex = () => createHash('sha256')
function encrypt(source, name) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(name))
  const hash = hex()
  source.on('data', (c) => hash.update(c))
  return pipeline(
    source,
    cipher,
    fs.createWriteStream(path.join(dir, name + '.enc'), { flags: 'wx', mode: 0o600 }),
  ).then(() => ({
    name,
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    sha256: hash.digest('hex'),
  }))
}
async function decrypt(entry, target) {
  const { name, iv, tag, sha256 } = entry
  if (!/^(manifest|database|[\w-]+\.wav)$/.test(name)) throw Error('非法对象名')
  const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'))
  cipher.setAAD(Buffer.from(name))
  cipher.setAuthTag(Buffer.from(tag, 'hex'))
  const hash = hex()
  cipher.on('data', (c) => hash.update(c))
  await pipeline(fs.createReadStream(path.join(dir, name + '.enc')), cipher, target)
  if (hash.digest('hex') !== sha256) throw Error('文件校验失败')
}
function run(...cmd) {
  const proc = spawn('docker', [...args, ...pg, ...cmd], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const done = once(proc, 'close').then(([code]) => {
    if (code) throw Error('PostgreSQL 归档命令失败')
  })
  return { proc, done }
}
function idle() {
  if (
    sql(
      "select exists(select 1 from meetings where status in ('live','processing') union all select 1 from jobs where state='running')",
    ) !== 'f'
  )
    throw Error('请先结束会议并等待任务完成')
}
const schema = () => sql('select name,digest from schema_migrations order by name')
const counts = () =>
  sql(
    'select (select count(*) from users),(select count(*) from meetings),(select count(*) from segments),(select count(*) from tracks),(select count(*) from tasks)',
  )
const started = Date.now()
if (saving) {
  idle()
  const running = dc('ps', '--services', '--status', 'running')
    .split(/\s+/)
    .filter((n) => ['api', 'gateway'].includes(n))
  if (running.length) dc('stop', ...running)
  try {
    idle()
    fs.mkdirSync(dir, { mode: 0o700 })
    const { proc, done } = run(
      'pg_dump',
      '-U',
      'postgres',
      '-d',
      'ameet',
      '-Fc',
      '--data-only',
      '--exclude-table=schema_migrations',
      '--exclude-table=sessions',
      '--no-owner',
    )
    proc.stdin.end()
    const [database] = await Promise.all([encrypt(proc.stdout, 'database'), done])
    const files = []
    const names = sql('select id from tracks order by id').split(/\s+/).filter(Boolean)
    for (const id of names) {
      if (!/^[\w-]+$/.test(id)) throw Error('非法音轨编号')
      const filename = id + '.wav'
      files.push(await encrypt(fs.createReadStream(path.join(media, filename)), filename))
    }
    const manifest = {
      format: 1,
      version: JSON.parse(fs.readFileSync('package.json')).version,
      schema: schema(),
      counts: counts(),
      database,
      files,
    }
    const meta = await encrypt(Readable.from([Buffer.from(JSON.stringify(manifest))]), 'manifest')
    fs.writeFileSync(path.join(dir, 'archive.json'), JSON.stringify(meta), { mode: 0o600, flag: 'wx' })
    console.log('已加密备份', dir, files.length, 'tracks')
  } finally {
    if (running.length) dc('start', ...running)
  }
} else {
  if (/^(api|gateway)$/m.test(dc('ps', '--services', '--status', 'running')) || fs.readdirSync(media).length)
    throw Error('只允许恢复至空媒体目录和未启动 API 的新实例')
  const occupied = sql(
    "select relname from pg_stat_user_tables where schemaname='public' and relname<>'schema_migrations' and n_live_tup>0",
  )
  if (
    occupied ||
    sql(
      'select exists(select 1 from users union all select 1 from meetings union all select 1 from metadata)',
    ) !== 'f'
  )
    throw Error('目标库非空')
  const buf = []
  await decrypt(
    JSON.parse(fs.readFileSync(path.join(dir, 'archive.json'))),
    new Writable({
      write(c, e, cb) {
        buf.push(c)
        cb()
      },
    }),
  )
  const manifest = JSON.parse(Buffer.concat(buf))
  if (manifest.format !== 1 || manifest.schema !== schema()) throw Error('请使用同一迁移版本')
  for (const item of [manifest.database, ...manifest.files])
    await decrypt(
      item,
      new Writable({
        write(c, e, cb) {
          cb()
        },
      }),
    )
  for (const item of manifest.files)
    await decrypt(item, fs.createWriteStream(path.join(media, item.name), { flags: 'wx', mode: 0o600 }))
  const { proc, done } = run(
    'pg_restore',
    '-U',
    'postgres',
    '-d',
    'ameet',
    '--data-only',
    '--single-transaction',
    '--disable-triggers',
    '--no-owner',
    '--exit-on-error',
  )
  proc.stdout.resume()
  await Promise.all([decrypt(manifest.database, proc.stdin), done])
  sql(
    "BEGIN; DELETE FROM invitations; UPDATE meetings SET body=body-'guest' WHERE body ? 'guest'; UPDATE jobs SET state='failed',error='restored: manual review' WHERE state IN ('waiting','running'); COMMIT;",
  )
  if (manifest.counts !== counts()) throw Error('恢复数量不匹配')
  console.log('数据库和媒体恢复校验通过', manifest.counts)
}
console.log('elapsed_ms', Date.now() - started)
