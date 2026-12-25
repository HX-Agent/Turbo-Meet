import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
fs.mkdirSync('.cache', { recursive: true })
const directory = fs.mkdtempSync(path.resolve('.cache/admin-'))
Object.assign(process.env, {
  DATA_DIR: directory,
  DEMO: 'false',
  HOST: '127.0.0.1',
  TASK_API: '',
  WEBHOOK_URL: '',
})
const { app } = await import('../server/api.js')
const { seed } = await import('../server/domain.js')
const { db } = await import('../server/db.js')
await seed()
test('正式模式初始化、密码登录、通讯录导入和重启恢复', async () => {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  try {
    const post = (key, data, cookie = '') =>
      fetch(base + key, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify(data),
      })
    const pass = randomUUID(),
      user = { id: 'manager', name: '测试经理', pass }
    const a = await post('setup', user)
    assert.equal(a.status, 200)
    assert.equal((await post('setup', user)).status, 403)
    assert.equal((await post('login', { uid: 'manager' })).status, 401)
    const session = await post('login', { uid: 'manager', pass })
    const cookie = session.headers.get('set-cookie').split(';')[0]
    const r = await post(
      'users',
      { csv: 'id,name,department,aliases,pass\nstaff,测试,技术,测试员|小试,' + pass },
      cookie,
    )
    assert.equal(r.status, 200)
    const list = await r.json()
    assert.equal(list.length, 2)
    assert.ok(list.every((u) => !u.pw))
    assert.equal(
      (await post('users', { id: 'staff', name: '重复', pass: randomUUID(), createOnly: true }, cookie))
        .status,
      409,
    )
    assert.equal((await post('users', { csv: 'id,name\nstaff,重复一\nstaff,重复二' }, cookie)).status, 400)
    const employee = await post('login', { uid: 'staff', pass })
    assert.equal(employee.status, 200)
    assert.equal((await post('users', user, employee.headers.get('set-cookie').split(';')[0])).status, 403)
    const m = await post('meetings', { title: '重启恢复', participants: ['staff'] }, cookie)
    assert.equal(m.status, 200)
    db.close()
    const result = execFileSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--input-type=module',
        '-e',
        "import {all} from './server/db.js';console.log(all('meeting')[0].title,all('user').length)",
      ],
      { encoding: 'utf8', windowsHide: true },
    )
    assert.equal(result.trim(), '重启恢复 2')
  } finally {
    server.close()
  }
})
