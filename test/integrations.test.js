import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
fs.mkdirSync('.cache', { recursive: true })
Object.assign(process.env, {
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/ports-')),
  DEMO: 'true',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
  LOCAL_AI: 'false',
})
import { contractSchemas, directoryBatch } from '../server/integration-contracts.ts'
test('接入规范 · 已交付 JSON Schema 与运行时一致，示例目录可验证', () => {
  const read = (file) => JSON.parse(fs.readFileSync(new URL('../docs/' + file, import.meta.url), 'utf8'))
  assert.deepEqual(JSON.parse(JSON.stringify(contractSchemas())), read('AMeet-integration-schemas.json'))
  const batch = directoryBatch.parse({ ...read('企业目录示例.json'), revision: 1 })
  assert.equal(batch.members[0].departmentId, batch.departments[1].id)
})
const { app } = await import('../server/api.js')
const { cfg } = await import('../server/config.ts')
const { seed, create } = await import('../server/domain.js')
const { userToken, db, get, all } = await import('../server/db.js')
const { tick } = await import('../server/jobs.js')
const { resolveVerifiedIdentity, messageFor, businessReference } = await import('../server/integrations.ts')
const { validateTaskConfig, exchangeTask, destination } = await import('../server/task-port.ts')
await seed()
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
const admin = 'ameet=' + (await userToken('u0'))
const staff = 'ameet=' + (await userToken('u1'))
const call = async (endpoint, body, expected = 200, auth = admin) => {
  const h = auth.startsWith('Bearer') ? { authorization: auth } : { cookie: auth }
  const r = await fetch(base + endpoint, {
    method: body ? 'POST' : 'GET',
    headers: { ...h, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json()
  assert.equal(r.status, expected, endpoint + ' ' + (data.error || r.status))
  return data
}
after(() => {
  server.close()
  db.close()
})
const setting = 'integrations',
  directory = setting + '/directory',
  plan = setting + '/sources'
const apply = async (batch) => {
  const { confirmation } = await call(directory, { batch })
  return call(directory, { batch, confirmation })
}
const sources = {
  login: '飞书',
  people: '飞书',
  organization: '飞书',
  positions: 'OA',
  messages: '企业微信',
  reports: '飞书',
  tasks: '飞书',
  business: ['TDMS', '飞书'],
}
const entry = { uid: 'u1', subject: 'tenant-open-1' }
const delta = (sequence, members, extra = {}) => ({
  revision: 1,
  source: '飞书',
  sequence,
  members,
  ...extra,
})

test('接入配置 · 默认本地，只有管理员网页会话可变更，配置不会打开网络连接', async () => {
  const initial = await call(setting)
  assert.deepEqual(initial.runtime, { login: 'local', tasks: 'local', events: 'local' })
  await call(setting, undefined, 403, staff)
  await call(plan, { revision: 0, sources }, 403, 'Bearer ' + (await userToken('u0', 'agent')))
  await call(plan, { revision: 0, sources: { people: 'https://invalid.local' } }, 400)
  const result = await call(plan, { revision: 0, sources })
  assert.equal(result.revision, 1)
  assert.equal(result.directories.length, 4)
  assert.deepEqual(initial.runtime, result.runtime)
  await call(plan, { revision: 0, sources: {} }, 409)
  assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0)
})

test('目录 · 同名分离、预览不写库、跨来源映射、部门树、岗位和身份权限', async () => {
  const batch = delta(
    1,
    [
      { ...entry, name: '张工', departmentId: 'a' },
      { uid: 'test2', subject: 'tenant-open-2', name: '张工', create: true },
    ],
    {
      departments: [
        { id: 'a', name: '试验室', parent: 'g' },
        { id: 'g', name: '研发' },
      ],
    },
  )
  const preview = await call(directory, { batch })
  assert.ok(!get('user', 'test2'))
  await call(
    directory,
    { batch: { ...batch, members: [{ ...entry, enabled: false }] }, confirmation: preview.confirmation },
    409,
  )
  await call(directory, { batch, confirmation: preview.confirmation })
  assert.equal(get('user', 'u1').department, '试验室')
  assert.equal(get('user', 'test2').admin, false)
  await call(directory, { batch }, 409)
  assert.equal(await resolveVerifiedIdentity({ source: '飞书', subject: entry.subject }), 'u1')
  assert.equal(await resolveVerifiedIdentity({ source: 'OA', subject: entry.subject }), null)
  await apply(delta(1, [{ uid: 'u1', subject: 'oa-81', position: '主管' }], { source: 'OA' }))
  await apply(delta(1, [{ uid: 'u1', subject: 'wx-7' }], { source: '企业微信' }))
  assert.equal(get('user', 'u1').position, '主管')
  assert.doesNotMatch(JSON.stringify(await call('users', undefined, 200, staff)), /tenant-open|oa-81|wx-7/)
  const m = await create({ title: '模拟会议', participants: ['u1'] }, 'u0')
  const msg = await messageFor('invitation', 'u1', m.id, 'evt')
  assert.equal(msg.recipient, 'wx-7')
  assert.equal(await messageFor('invitation', 'u1', 'missing', 'evt'), null)
  assert.doesNotMatch(JSON.stringify(msg), /模拟会议/)
  const pub = all('meeting').find((m) => m.status === 'published' && m.host === 'u0')
  const ref = {
    source: '飞书',
    projectId: pub.project_id,
    meetingId: pub.id,
    kind: 'project',
    externalId: 'A',
  }
  assert.deepEqual(await businessReference('u0', ref), ref)
  await assert.rejects(businessReference('u0', { ...ref, meetingId: 'missing' }))
})

test('集成边界 · 消息和业务关联必须满足来源、资源与人员权限', async () => {
  assert.equal(await messageFor('task', 'u1', 'missing', 'evt'), null)
  assert.equal(await messageFor('report', 'u1', 'missing', 'evt'), null)
  await assert.rejects(
    businessReference('u0', { source: '企业微信', projectId: 'p', kind: 'project', externalId: 'A' }),
  )
  await assert.rejects(
    businessReference('u0', {
      source: '飞书',
      projectId: 'missing',
      kind: 'project',
      externalId: 'A',
    }),
  )
  await assert.rejects(
    businessReference('u0', {
      source: '飞书',
      projectId: 'p',
      kind: 'project',
      externalId: 'A',
      meetingId: 'bad/id',
    }),
  )
})

test('目录 · 拒绝跨来源越权、错绑、循环和管理账号导入，调岗、撤销会话及令牌', async () => {
  const invalid = async (batch, code) => call(directory, { batch }, code)
  await invalid(delta(2, [{ ...entry, position: '经理' }]), 403)
  await invalid(delta(2, [{ ...entry, uid: 'u0' }]), 403)
  await invalid(delta(2, [{ ...entry, subject: 'other' }]), 409)
  await invalid(delta(2, [{ ...entry, uid: 'u3' }]), 409)
  await invalid(delta(2, [], { departments: [{ id: 'g', name: '研发', parent: 'a' }] }), 400)
  await invalid(delta(2, [{ ...entry, departmentId: 'none' }]), 400)
  await apply(delta(2, [{ ...entry, departmentId: 'g' }]))
  assert.equal(get('user', 'u1').department, '研发')
  const agent = 'Bearer ' + (await userToken('u1', 'agent'))
  await call('workspace', undefined, 200, agent)
  await apply(delta(3, [{ ...entry, enabled: false }]))
  await call('workspace', undefined, 401, agent)
  await call('workspace', undefined, 401, staff)
  await call('login', { uid: 'u1' }, 401)
  await call('meetings', { title: '不允许邀请离职人员', participants: ['u1'] }, 400)
  assert.equal(await resolveVerifiedIdentity({ source: '飞书', subject: entry.subject }), null)
  await call('users', { id: 'u1', name: '张工' })
  assert.equal(get('user', 'u1').disabled, true)
  await apply(delta(4, [{ ...entry, enabled: true }]))
  await call('workspace', undefined, 401, staff)
  await call('login', { uid: 'u1' })
  const old = await call(directory, { batch: delta(5, [entry]) })
  await call(plan, { revision: 1, sources: { ...sources, people: '企业微信', login: '企业微信' } })
  await call(directory, { batch: delta(5, [entry]), confirmation: old.confirmation }, 409)
  assert.equal(await resolveVerifiedIdentity({ source: '飞书', subject: entry.subject }), null)
  assert.equal(await resolveVerifiedIdentity({ source: '企业微信', subject: 'wx-7' }), 'u1')
})

test('任务接口 · 本地旧任务保持本地，项目范围、切换连接和外部版本校验', async () => {
  let sent = 0,
    remote,
    writes = 0
  const endpoint = createServer(async (req, res) => {
    sent++
    if (req.method === 'PUT') {
      writes++
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      remote = { ...JSON.parse(Buffer.concat(chunks)), status: 'doing', external_id: 'vendor-1' }
    }
    if (!remote) res.statusCode = 404
    res.end(JSON.stringify(remote || {}))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  const settings = {
    taskApi: 'http://127.0.0.1:' + endpoint.address().port,
    taskToken: 'mock',
    taskConnection: 'tenant-a',
    taskProjects: ['试点'],
  }
  const draft = async (project_id, text) => {
    const { id } = await call('meetings', { title: '模拟', project_id, participants: ['u1'] })
    const url = 'meetings/' + id
    await call(url + '/import', { text, consent: true })
    await tick('media')
    return await call(url)
  }
  const publish = async (m) => {
    await call('meetings/' + m.id + '/publish', m)
    return all('task').find((t) => t.mid === m.id)
  }
  try {
    const local = await publish(await draft('试点', '陈工明天提交本地清单。'))
    const stale = await draft('试点', '陈工明天提交设备排程。')
    Object.assign(cfg, settings)
    validateTaskConfig(cfg)
    assert.throws(() => validateTaskConfig({ ...cfg, serverMode: true }))
    assert.throws(() =>
      validateTaskConfig({ ...cfg, serverMode: true, taskApi: 'https://task.example', taskProjects: null }),
    )
    await call('meetings/' + stale.id + '/publish', stale, 409)
    await call('tasks/' + local.id, { status: 'doing' })
    const revised = await draft('试点', '陈工后天提交本地清单。')
    revised.items[0].target = local.id
    await publish(revised)
    const correction = all('task_proposal').find((p) => p.meetingId === revised.id)
    assert.ok(correction)
    assert.equal(get('task', local.id).mid, local.mid)
    assert.equal((await publish(await draft('未开放', '陈工明天提交材料。'))).delivery, undefined)
    const task = await publish(await call('meetings/' + stale.id))
    cfg.taskConnection = 'tenant-b'
    await tick('office')
    assert.equal(sent, 0)
    assert.equal((await call('tasks')).find((t) => t.id === task.id).delivery.paused, true)
    await call('tasks/' + task.id, { status: 'done' }, 409)
    const [job] = (await call('meetings/' + task.mid)).jobs
    assert.equal(job.state, 'failed')
    cfg.taskConnection = 'tenant-a'
    await call('meetings/' + task.mid + '/retry-job', { id: job.id })
    await tick('office')
    assert.equal(writes, 1)
    assert.equal(remote.revision, 1)
    assert.ok(!remote.summary && !remote.history && !remote.delivery)
    const saved = get('task', task.id)
    assert.equal(saved.delivery.revision, 1)
    assert.equal(saved.history.length, 2)
    assert.equal((await exchangeTask(cfg, saved, false)).status, 'doing')
    remote.revision = 99
    await assert.rejects(exchangeTask(cfg, saved, true, 'id'), /版本冲突/)
    remote.external_id = 'wrong'
    await assert.rejects(exchangeTask(cfg, saved, false), /编号不匹配/)
    remote = null
    await assert.rejects(exchangeTask(cfg, saved, true, 'id'), /原记录不存在/)
    assert.equal(writes, 1)
    assert.equal(destination(cfg, '其他'), null)
  } finally {
    cfg.taskApi = ''
    endpoint.close()
  }
})
