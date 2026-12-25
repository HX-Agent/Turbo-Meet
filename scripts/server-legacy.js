import { DatabaseSync, backup } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const [op, base, space, source] = process.argv.slice(2)
assert.ok(
  ['demo', 'trial', 'internal'].includes(space) && path.isAbsolute(base),
  'snapshot|load ABSOLUTE_DIR demo|trial|internal [SQLITE_DIR]',
)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function hashFile(file) {
  const digest = createHash('sha256')
  for await (const b of fs.createReadStream(file)) digest.update(b)
  return digest.digest('hex')
}
const location = path.join(base, space)
const json = path.join(location, 'report.json')
const sqlite = path.join(location, 'ameet.sqlite')
const rows = (db) =>
  db
    .prepare('SELECT kind,body FROM records ORDER BY rowid')
    .all()
    .map((r) => ({ kind: r.kind, v: JSON.parse(r.body) }))
const kinds = ['user', 'meeting', 'version', 'task', 'notice', 'audit']
if (op === 'snapshot') {
  const origin = path.resolve(source || { demo: 'data', trial: 'private-data/internet' }[space])
  const src = new DatabaseSync(path.join(origin, 'ameet.sqlite'), { readOnly: true })
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  fs.mkdirSync(location, { mode: 0o700 })
  fs.mkdirSync(path.join(location, 'media'), { mode: 0o700 })
  try {
    await backup(src, sqlite)
  } finally {
    src.close()
  }
  const db = new DatabaseSync(sqlite, { readOnly: true })
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  const data = rows(db)
  const users = new Set(data.filter((x) => x.kind === 'user').map((x) => x.v.id))
  const mids = new Set(data.filter((x) => x.kind === 'meeting').map((x) => x.v.id))
  const report = {
    space,
    counts: {},
    skipped: ['sessions', 'jobs', 'request', 'meta', 'guest', 'passwords', 'admin', 'external deliveries'],
    issues: [],
    media: [],
    extraFiles: [],
    fields: {},
    sessions: db.prepare('SELECT count(*) AS n FROM sessions').get().n,
    jobs: db.prepare('SELECT state,count(*) AS n FROM jobs GROUP BY state').all(),
    sqlite: await hashFile(sqlite),
  }
  const problem = (type, id) => report.issues.push({ type, id })
  for (const { kind, v } of data) {
    report.counts[kind] = (report.counts[kind] || 0) + 1
    report.fields[kind] = [...new Set([...(report.fields[kind] || []), ...Object.keys(v)])]
    if (![...kinds, 'meta', 'request'].includes(kind)) problem('unknown kind', kind)
    if (kind === 'task' && (!users.has(v.owner) || !mids.has(v.mid))) problem('task relation', v.id)
    if (kind !== 'meeting') continue
    if (['live', 'processing'].includes(v.status)) problem('active', v.id)
    if (![v.host, ...v.participants].every((id) => users.has(id))) problem('member', v.id)
    for (const item of v.items)
      if (item.refs?.some((id) => !v.rows.some((r) => r.id === id))) problem('evidence', item.id)
    for (const row of v.rows)
      if (row.track && !v.media.some((t) => t.id === row.track)) problem('track', row.id)
    for (const t of v.media) {
      if (!/^[\w-]+$/.test(t.id)) {
        problem('invalid file id', t.id)
        continue
      }
      const file = t.id + '.wav',
        from = path.join(origin, 'media', file),
        to = path.join(location, 'media', file)
      if (!fs.existsSync(from) || !fs.lstatSync(from).isFile()) {
        problem('missing file', file)
        continue
      }
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
      const digest = await hashFile(to)
      if (digest !== (await hashFile(from))) problem('unstable file', file)
      report.media.push({
        file,
        bytes: fs.statSync(to).size,
        sha256: digest,
        offsetMs: Math.round(t.offset * 1000),
      })
    }
  }
  if (fs.existsSync(path.join(origin, 'media')))
    report.extraFiles = fs
      .readdirSync(path.join(origin, 'media'))
      .filter((f) => !report.media.some((m) => m.file === f))
  db.close()
  fs.writeFileSync(json, JSON.stringify(report, null, 2), { mode: 0o600 })
  console.log(
    space,
    report.counts,
    'media',
    report.media.length,
    'issues',
    report.issues.length,
    'unreferenced',
    report.extraFiles.length,
  )
  if (report.issues.length) process.exitCode = 1
} else if (op === 'load') {
  assert.equal(process.env.AMEET_SERVER, '1')
  assert.equal(process.env.PGUSER, 'postgres')
  const report = JSON.parse(fs.readFileSync(json))
  assert.equal(report.space, space)
  assert.equal(report.issues.length, 0)
  assert.equal(await hashFile(sqlite), report.sqlite)
  const copy = new DatabaseSync(sqlite, { readOnly: true })
  const data = rows(copy)
  copy.close()
  const { atomic, db, put, get } = await import('../server/db.js')
  const { media } = await import('../server/config.ts')
  let inserted = 0,
    skipped = 0
  try {
    await atomic(async () => {
      const ids = (await db.query('SELECT * FROM legacy_ids')).rows
      if (ids.some((r) => r.space !== space)) throw Error('不同旧空间必须使用不同的演练库')
      if (
        !ids.length &&
        ((await db.query('SELECT 1 FROM users LIMIT 1')).rowCount || fs.readdirSync(media).length)
      )
        throw Error('仅允许导入空演练库')
      for (const entry of report.media) {
        assert.match(entry.file, /^[\w-]+\.wav$/)
        const from = path.join(location, 'media', entry.file),
          to = path.join(media, entry.file)
        assert.equal(await hashFile(from), entry.sha256)
        if (!fs.existsSync(to)) fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
        assert.equal(await hashFile(to), entry.sha256)
      }
      for (const kind of kinds)
        for (const { v } of data.filter((row) => row.kind === kind)) {
          if (kind === 'user') {
            delete v.pw
            v.admin = false
          }
          if (kind === 'meeting') {
            delete v.guest
            delete v.modelPlan
            delete v.audioPaused
            v.liveAI = false
            v.useAI = false
            v.aiLocal = false
          }
          if (kind === 'task') {
            delete v.delivery
            delete v.synced
            delete v.sync
            delete v.external_id
            delete v.url
          }
          const digest = sha(JSON.stringify(v))
          const old = ids.find((x) => x.kind === kind && x.old_id === v.id)
          if (old) {
            assert.equal(old.digest, digest)
            assert.ok(await get(kind, v.id))
            skipped++
            continue
          }
          assert.ok(!(await get(kind, v.id)), '标识冲突')
          await put(kind, v)
          await db.query('INSERT INTO legacy_ids(space,kind,old_id,new_id,digest) VALUES($1,$2,$3,$3,$4)', [
            space,
            kind,
            v.id,
            digest,
          ])
          inserted++
        }
      for (const { v } of data.filter((x) => x.kind === 'meeting')) {
        const current = await get('meeting', v.id)
        for (const field of ['host', 'participants', 'start', 'rows', 'media', 'summary', 'items'])
          assert.deepEqual(current[field], v[field], '会议核对失败 ' + field)
      }
    })
    console.log(space, 'inserted', inserted, 'verified existing', skipped)
  } finally {
    await db.close()
  }
} else throw Error('snapshot / load')
