import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'

fs.mkdirSync('.cache', { recursive: true })
Object.assign(process.env, {
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/f406-')),
  DEMO: 'true',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3860',
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
  LOCAL_AI: 'false',
})

import {
  INTEGRATION_CONTRACT_VERSION,
  contractSchemas,
  identityMappingV1,
  taskExchangeV1,
  taskExchangeReceiptV1,
  exchangeErrorV1,
} from '../server/integration-contracts.ts'

const { app } = await import('../server/api.js')
const { seed } = await import('../server/domain.js')
const { userToken, db, get, put, all } = await import('../server/db.js')
const {
  DEFAULT_SANDBOX_SOURCE,
  DEFAULT_SANDBOX_TENANT,
  fixedIntegrationFixtures,
  readSandboxState,
  configureSandbox,
  bindLocalIdentity,
  revokeLocalIdentity,
  resolveLocalIdentity,
  dispatchLocalTask,
  applyLocalReceipt,
  queryLocalResource,
} = await import('../server/integration-sandbox.ts')

await seed()
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
const adminCookie = 'ameet=' + (await userToken('u0'))
const staffCookie = 'ameet=' + (await userToken('u1'))
const adminBearer = 'Bearer ' + (await userToken('u0', 'agent'))

const call = async (endpoint, body, expected = 200, auth = adminCookie) => {
  const headers = auth.startsWith('Bearer') ? { authorization: auth } : { cookie: auth }
  const res = await fetch(base + endpoint, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  assert.equal(res.status, expected, endpoint + ' ' + JSON.stringify(data))
  return data
}

after(() => {
  server.close()
  db.close()
})

const readDoc = (name) => JSON.parse(fs.readFileSync(new URL('../docs/' + name, import.meta.url), 'utf8'))

test('F-406-A · 版本化契约 Schema、示例文件与敏感字段拦截', () => {
  const generated = JSON.parse(JSON.stringify(contractSchemas()))
  const documented = readDoc('AMeet-integration-schemas.json')
  assert.deepEqual(generated, documented)
  for (const key of ['identityMappingV1', 'taskExchangeV1', 'taskExchangeReceiptV1', 'exchangeErrorV1']) {
    const schema = generated[key]
    assert.ok(schema, 'missing schema ' + key)
    for (const field of ['schemaVersion', 'tenantId', 'source', 'revision'])
      assert.ok(schema.required.includes(field), key + ' must require ' + field)
  }

  const examples = readDoc('integration-examples-v1.json')
  assert.equal(examples.contractVersion, INTEGRATION_CONTRACT_VERSION)
  assert.equal(identityMappingV1.parse(examples.success.identityMappingV1).schemaVersion, '1.0')
  assert.equal(taskExchangeV1.parse(examples.success.taskExchangeCreateV1).action, 'create')
  assert.equal(taskExchangeV1.parse(examples.success.taskExchangeUpdateV1).action, 'update')
  assert.equal(taskExchangeV1.parse(examples.success.taskExchangeCancelV1).action, 'cancel')
  assert.equal(taskExchangeReceiptV1.parse(examples.success.taskExchangeReceiptV1).outcome, 'accepted')
  assert.equal(exchangeErrorV1.parse(examples.rejection.transcriptForbidden).code, 'TRANSCRIPT_FORBIDDEN')
  assert.equal(exchangeErrorV1.parse(examples.rejection.versionConflict).code, 'VERSION_CONFLICT')
  assert.equal(exchangeErrorV1.parse(examples.fieldError.response).code, 'VALIDATION_ERROR')

  assert.equal(taskExchangeV1.safeParse(examples.fieldError.invalidTaskPayloadSample).success, false)

  // Strict schema must forbid leaking raw transcript or meeting summary inside task exchange payloads
  const leaked = {
    ...examples.success.taskExchangeCreateV1,
    payload: {
      ...examples.success.taskExchangeCreateV1.payload,
      transcript: '会议原文不得随任务外发',
    },
  }
  assert.equal(taskExchangeV1.safeParse(leaked).success, false)
})

test('F-406-B · 幂等重放、版本冲突、越权租户与原文拒访审计', async () => {
  await configureSandbox('u0', { reset: true })
  const fx = fixedIntegrationFixtures()

  // 1. Identity bind idempotency & conflict
  const b1 = await bindLocalIdentity('u0', fx.identityBind)
  assert.equal(b1.ok, true)
  assert.equal(b1.event.outcome, 'accepted')

  const bDup = await bindLocalIdentity('u0', { ...fx.identityBind, requestId: 'req-id-bind-dup' })
  assert.equal(bDup.ok, true)
  assert.equal(bDup.event.outcome, 'duplicate')
  assert.equal(bDup.data.internalUid, b1.data.internalUid)

  const bConflict = await bindLocalIdentity('u0', {
    ...fx.identityBind,
    requestId: 'req-id-bind-conflict',
    internalUid: 'u2',
  })
  assert.equal(bConflict.ok, false)
  assert.equal(bConflict.error.code, 'IDEMPOTENCY_CONFLICT')

  // 2. Admin account & disabled account protection
  const adminBind = await bindLocalIdentity('u0', {
    ...fx.identityBind,
    requestId: 'req-id-admin',
    idempotencyKey: 'idem-id-admin',
    externalSubject: 'ext-admin-01',
    internalUid: 'u0',
  })
  assert.equal(adminBind.ok, false)
  assert.equal(adminBind.error.code, 'FORBIDDEN')

  await put('user', { id: 'u_off', name: '离职测试', department: '测试部', admin: false, disabled: true, aliases: [] })
  const disabledBind = await bindLocalIdentity('u0', {
    ...fx.identityBind,
    requestId: 'req-id-disabled',
    idempotencyKey: 'idem-id-disabled',
    externalSubject: 'ext-disabled-01',
    internalUid: 'u_off',
  })
  assert.equal(disabledBind.ok, false)
  assert.equal(disabledBind.error.code, 'DISABLED_ACCOUNT')

  // 3. Cross-tenant & unauthorized source / project
  const crossTenant = await bindLocalIdentity('u0', {
    ...fx.identityBind,
    requestId: 'req-id-xtenant',
    idempotencyKey: 'idem-id-xtenant',
    tenantId: 'tenant-other-99',
  })
  assert.equal(crossTenant.ok, false)
  assert.equal(crossTenant.error.code, 'TENANT_MISMATCH')

  const badProject = await dispatchLocalTask('u0', {
    ...fx.taskCreate,
    requestId: 'req-task-badproj',
    idempotencyKey: 'idem-task-badproj',
    projectId: '未授权涉密项目',
  })
  assert.equal(badProject.ok, false)
  assert.equal(badProject.error.code, 'FORBIDDEN')

  // 4. Task dispatch idempotency, conflict, update, and stale receipt rejection
  const t1 = await dispatchLocalTask('u0', fx.taskCreate)
  assert.equal(t1.ok, true)
  assert.equal(t1.data.outcome, 'accepted')

  const tDup = await dispatchLocalTask('u0', { ...fx.taskCreate, requestId: 'req-task-dup' })
  assert.equal(tDup.ok, true)
  assert.equal(tDup.data.outcome, 'duplicate')
  assert.equal(tDup.data.externalId, t1.data.externalId)
  assert.equal(Object.keys((await readSandboxState()).tasks).length, 1)

  const tIdemConflict = await dispatchLocalTask('u0', {
    ...fx.taskCreate,
    requestId: 'req-task-idem-conflict',
    payload: { ...fx.taskCreate.payload, title: '被篡改的任务标题' },
  })
  assert.equal(tIdemConflict.ok, false)
  assert.equal(tIdemConflict.error.code, 'IDEMPOTENCY_CONFLICT')

  const t2 = await dispatchLocalTask('u0', {
    ...fx.taskCreate,
    eventId: 'evt-task-upd-002',
    requestId: 'req-task-upd-002',
    idempotencyKey: 'idem-task-upd-002',
    action: 'update',
    revision: 2,
    externalId: t1.data.externalId,
    payload: { ...fx.taskCreate.payload, status: 'doing' },
  })
  assert.equal(t2.ok, true)
  assert.equal(t2.data.revision, 2)

  const staleReceipt = await applyLocalReceipt('u0', {
    ...fx.taskReceipt,
    receiptId: 'rcpt-stale-001',
    requestId: 'req-rcpt-stale-001',
    idempotencyKey: 'idem-rcpt-stale-001',
    externalId: t1.data.externalId,
    revision: 1,
    status: 'pending',
  })
  assert.equal(staleReceipt.ok, false)
  assert.equal(staleReceipt.error.code, 'VERSION_CONFLICT')

  const okReceipt = await applyLocalReceipt('u0', {
    ...fx.taskReceipt,
    receiptId: 'rcpt-v2-001',
    requestId: 'req-rcpt-v2-001',
    idempotencyKey: 'idem-rcpt-v2-001',
    externalId: t1.data.externalId,
    revision: 2,
    status: 'done',
  })
  assert.equal(okReceipt.ok, true)
  assert.equal(okReceipt.data.status, 'done')

  // Duplicate receipt replay preserves state
  const dupReceipt = await applyLocalReceipt('u0', {
    ...fx.taskReceipt,
    receiptId: 'rcpt-v2-001',
    requestId: 'req-rcpt-v2-dup',
    idempotencyKey: 'idem-rcpt-v2-001',
    externalId: t1.data.externalId,
    revision: 2,
    status: 'done',
  })
  assert.equal(dupReceipt.ok, true)
  assert.equal(dupReceipt.event.outcome, 'duplicate')

  // 5. Identity revocation blocks resolve and receipt actorSubject
  const revoked = await revokeLocalIdentity('u0', {
    tenantId: DEFAULT_SANDBOX_TENANT,
    source: DEFAULT_SANDBOX_SOURCE,
    externalSubject: fx.identityBind.externalSubject,
    requestId: 'req-revoke-001',
    reason: '调离项目组',
  })
  assert.equal(revoked.ok, true)

  const resolvedAfterRevoke = await resolveLocalIdentity({
    tenantId: DEFAULT_SANDBOX_TENANT,
    source: DEFAULT_SANDBOX_SOURCE,
    externalSubject: fx.identityBind.externalSubject,
    requestId: 'req-resolve-after-revoke',
  })
  assert.equal(resolvedAfterRevoke.ok, false)
  assert.equal(resolvedAfterRevoke.error.code, 'REVOKED')

  // 6. Transcript / audio resource probe is rejected and written to audit_log with zero leakage
  const probe = await queryLocalResource('u0', {
    tenantId: DEFAULT_SANDBOX_TENANT,
    source: DEFAULT_SANDBOX_SOURCE,
    requestId: 'req-probe-transcript-1',
    idempotencyKey: 'idem-probe-transcript-1',
    resourceKind: 'transcript',
    resourceId: 'meeting-demo-001',
  })
  assert.equal(probe.ok, false)
  assert.equal(probe.error.code, 'TRANSCRIPT_FORBIDDEN')
  assert.equal('data' in probe, false)
  const auditRows = await all('audit')
  const auditRow = auditRows.find((row) => row.action === '拦截外部越权索取原文')
  assert.ok(auditRow, 'transcript rejection must be recorded in audit records')
  assert.match(auditRow.details, /req-probe-transcript-1/)

  // 7. HTTP access control: non-admin & agent token forbidden
  await call('integrations/sandbox', undefined, 403, staffCookie)
  await call('integrations/sandbox/simulate', { scenario: 'happy_path' }, 403, adminBearer)
})

test('F-406-C · 本地联调夹具、故障模拟、停用降级与零外部网络调用', async () => {
  const initialConfig = await call('integrations')
  assert.deepEqual(initialConfig.runtime, { login: 'local', tasks: 'local', events: 'local' })

  await call('integrations/sandbox/config', { reset: true })

  // Happy path + fault simulations over HTTP API
  const happy = await call('integrations/sandbox/simulate', { scenario: 'happy_path' })
  assert.equal(happy.steps.length, 3)
  assert.equal(happy.steps.every((s) => s.ok), true)
  assert.equal(happy.steps[2].data.status, 'doing')

  const dup = await call('integrations/sandbox/simulate', { scenario: 'duplicate' })
  assert.equal(dup.steps[1].ok, true)
  assert.equal(dup.steps[2].ok, true)
  assert.equal(dup.steps[2].data.outcome, 'duplicate')

  for (const [scenario, expectedCode] of [
    ['unauthorized', 'FORBIDDEN'],
    ['timeout', 'TIMEOUT'],
    ['failed', 'VALIDATION_ERROR'],
    ['transcript_probe', 'TRANSCRIPT_FORBIDDEN'],
  ]) {
    const res = await call('integrations/sandbox/simulate', { scenario })
    const last = res.steps.at(-1)
    assert.equal(last.ok, false, scenario + ' should fail')
    assert.equal(last.error.code, expectedCode)
    assert.ok(last.event.requestId)
    assert.ok(last.event.outcome)
  }

  // Every recorded event carries requestId and outcome
  const snapshot = await call('integrations/sandbox')
  assert.equal(snapshot.mode, 'local')
  assert.ok(snapshot.events.length >= 6)
  for (const ev of snapshot.events) {
    assert.ok(ev.requestId)
    assert.ok(ev.outcome)
  }

  // AC-406-01: Disabling adapter blocks external exchange cleanly while local meetings keep working
  const disabledState = await call('integrations/sandbox/config', { enabled: false })
  assert.equal(disabledState.enabled, false)
  const blockedRun = await call('integrations/sandbox/simulate', { scenario: 'happy_path' })
  assert.equal(blockedRun.steps[0].ok, false)
  assert.equal(blockedRun.steps[0].error.code, 'ADAPTER_DISABLED')

  // Local meeting creation & workspace read still work normally with adapter disabled
  const created = await call('meetings', {
    title: '停用外部适配器后的本地例会',
    project_id: '试点',
    participants: ['u1'],
    record: false,
    useAI: false,
  })
  assert.ok(created.id)
  const stored = await get('meeting', created.id)
  assert.equal(stored.title, '停用外部适配器后的本地例会')

  // Runtime remains strictly local with zero outbound jobs queued
  const afterConfig = await call('integrations')
  assert.deepEqual(afterConfig.runtime, { login: 'local', tasks: 'local', events: 'local' })
  assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0)
})
