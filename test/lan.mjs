// Isolated project only. No passwords or invitation URLs in output.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { randomBytes, createHash, X509Certificate } from 'node:crypto'
import { chromium } from 'playwright-core'
const root = process.argv[2] || 'D:/AMeet-Server-Test'
const env = root + '/config/server.env'
process.loadEnvFile(env)
const base = process.env.BASE_URL
assert.equal(new URL(base).port, '8443')
const dc = (...args) =>
  execFileSync(
    'docker',
    ['compose', '--env-file', env, '-p', 'ameet-check', '-f', 'compose.server.yaml', ...args],
    { encoding: 'utf8', windowsHide: true },
  ).trim()
const sql = (q) => dc('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'ameet', '-Atc', q)
const ca = fs.readFileSync(root + '/config/ca.crt')
const passFile = path.join(root, 'secrets', 'check-only')
if (!fs.existsSync(passFile)) fs.writeFileSync(passFile, randomBytes(24).toString('hex'), { mode: 0o600 })
const pass = fs.readFileSync(passFile, 'utf8')
const restored = process.argv.includes('--restored')
if (!restored && sql('select count(*) from users') === '0') {
  const result = execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      env,
      '-p',
      'ameet-check',
      '-f',
      'compose.server.yaml',
      'exec',
      '-T',
      'api',
      'sh',
      '-c',
      'read -r p; (sleep 1; printf "%s\\n" "$p"; sleep 1; printf "%s\\n" "$p") | script -qec "node scripts/server-admin.js pilot Pilot" /dev/null',
    ],
    { input: pass + '\n', windowsHide: true, timeout: 20000, encoding: 'utf8' },
  )
  assert.ok(!result.includes(pass) && sql('select count(*) from users where is_admin') === '1')
}
const caKey = createHash('sha256')
  .update(new X509Certificate(ca).publicKey.export({ type: 'spki', format: 'der' }))
  .digest('base64')
const leafKey = await new Promise((resolve, reject) =>
  https
    .get(base + '/api/session', { ca }, (r) => {
      assert.equal(r.statusCode, 200)
      resolve(
        createHash('sha256')
          .update(r.socket.getPeerX509Certificate().publicKey.export({ type: 'spki', format: 'der' }))
          .digest('base64'),
      )
      r.resume()
    })
    .on('error', reject),
)
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: [
    '--no-proxy-server',
    '--ignore-certificate-errors-spki-list=' + leafKey + ',' + caKey,
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--use-file-for-fake-video-capture=' + path.resolve('.cache/test-video.y4m'),
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ],
})
const page = async () => {
  const p = await browser.newPage()
  p.setDefaultTimeout(25000)
  await p.addInitScript(() => {
    window.connections = []
    const RTC = window.RTCPeerConnection
    window.RTCPeerConnection = class extends RTC {
      constructor(...args) {
        super(...args)
        window.connections.push(this)
      }
    }
    window.mediaStats = async () => {
      const stats = []
      for (const pc of window.connections)
        if (pc.connectionState === 'connected')
          (await pc.getStats()).forEach((x) => {
            if (x.type === 'inbound-rtp')
              stats.push({
                kind: x.kind,
                bytes: x.bytesReceived,
                frames: x.framesDecoded,
                samples: x.totalSamplesReceived,
              })
          })
      return stats
    }
  })
  await p.goto(base)
  await p.locator('[name=uid]').waitFor()
  assert.ok(await p.evaluate(() => isSecureContext && !!navigator.mediaDevices))
  return p
}
async function request(p, url, data, status = 200, extra = {}) {
  const [code, out] = await p.evaluate(
    async ({ url, data, extra }) => {
      const r = await fetch('/api/' + url, {
        method: data ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', ...extra },
        body: data ? JSON.stringify(data) : undefined,
      })
      return [r.status, await r.json()]
    },
    { url, data, extra },
  )
  if (![status].flat().includes(code))
    throw Error(url + ' HTTP ' + code + ' ' + (out.error || 'unexpected response'))
  return out
}
const login = async (p, uid) => {
  await p.fill('[name=uid]', uid)
  await p.fill('[name=pass]', pass)
  await p.getByRole('button', { name: '登录', exact: true }).click()
  await p.getByText('工作台', { exact: true }).first().waitFor()
}
const waitReview = async (p, key) => {
  for (let i = 0; i < 100; i++) {
    const m = await request(p, key)
    if (m.status === 'review') return m
    if (m.status === 'failed') throw Error(m.error)
    await p.waitForTimeout(500)
  }
  throw Error('review timeout')
}
let h, key
try {
  h = await page()
  await request(h, 'setup', {}, 403)
  await login(h, 'pilot')
  if (process.argv.includes('--models')) {
    const original = await request(h, 'models')
    assert.equal(original.profiles.length, 0)
    const target = original.policy.minutes === 10 ? 5 : 10
    await h.goto(base + '/#/settings')
    await h.getByRole('button', { name: /AI 模型管理/ }).click()
    try {
      await h.getByLabel('会中增量分析').selectOption(String(target))
      await h.getByRole('button', { name: '保存模型设置' }).click()
      await h.getByText('已保存，新建会议使用新配置').waitFor()
      const changed = await request(h, 'models')
      assert.equal(changed.policy.minutes, target)
      await request(h, 'models', original.policy, 409)
      const { id } = await request(h, 'meetings', { title: '本地模型验证', useAI: true, localText: true })
      key = 'meetings/' + id
      const m = await request(h, key)
      assert.equal(m.modelPlan.minutes, target)
      assert.equal(m.modelPlan.audio, null)
      assert.equal(m.modelPlan.text, null)
      assert.equal(m.aiLocal, true)
      await request(h, key + '/import', { consent: true, text: '今天决定试运行。' })
      const draft = await waitReview(h, key)
      assert.match(draft.engine, /Qwen/)
      const dashboard = await request(h, 'models')
        assert.ok(dashboard.stats.some((v) => v.kind === 'llm' && v.calls > 0))
        assert.ok(dashboard.stats.every((v) => Number.isSafeInteger(v.calls) && Number.isFinite(v.average)))
        assert.ok(dashboard.recent.length && dashboard.recent.every((v) => Number.isSafeInteger(v.at_ms)))
      console.log(
        'PASS PostgreSQL 005 admin policy, revision, per-meeting settings, local Qwen, usage records',
      )
    } finally {
      const fresh = await request(h, 'models')
      await request(h, 'models', { ...original.policy, revision: fresh.policy.revision })
    }
  } else if (process.argv.includes('--integrations')) {
    const original = await request(h, 'integrations')
    assert.equal(original.runtime.tasks, 'local')
    assert.equal(original.runtime.events, 'local')
    const marker = randomBytes(5).toString('hex')
    const userId = 'test_' + marker
    const source = '飞书演示'
    const sequence =
      +sql(
        "select coalesce(max((body->>'sequence')::bigint),0) from metadata where id='directory:v1:飞书演示'",
      ) + 1
    await h.goto(base + '/#/settings')
    const click = (name) => h.getByRole('button', { name, exact: true }).click()
    await click('企业系统接入 ＋')
    try {
      for (const [name, value] of Object.entries({
        统一登录: source,
        人员与账号状态: source,
        组织架构与部门归属: source,
        岗位: '致远OA',
        任务待办: source,
        会议与任务通知: '企业微信',
        报告推送: source,
        '业务系统（多个用顿号分隔）': '飞书演示、TDMS',
      }))
        await h.getByLabel(name, { exact: true }).fill(value)
      await click('保存来源')
      const input = h.getByLabel('选择目录文件')
      const batch = {
        source,
        sequence,
        departments: [
          { id: 'r', name: '技术中心' },
          { id: 's', name: '试验部', parent: 'r' },
        ],
        members: [
          { uid: userId, subject: 'ext_' + marker, name: '测试员工', departmentId: 's', create: true },
        ],
      }
      await input.setInputFiles({
        name: 'demo.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(batch)),
      })
      const confirm = h.getByRole('button', { name: '确认应用目录变更' })
      await confirm.waitFor()
      await h.locator('.toast').waitFor({ state: 'hidden' })
      await h.evaluate(() => window.scrollTo(0, 0))
      assert.ok(!(await request(h, 'users')).some((u) => u.id === userId))
      await h.setViewportSize({ width: 1440, height: 1100 })
      await h.screenshot({ path: '.cache/integrations.png', fullPage: true })
      await h.setViewportSize({ width: 390, height: 844 })
      assert.ok(await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await h.screenshot({ path: '.cache/integrations-mobile.png', fullPage: true })
      await confirm.click()
      await confirm.waitFor({ state: 'hidden' })
      const user = (await request(h, 'users')).find((u) => u.id === userId)
      assert.equal(user.department, '试验部')
      assert.ok(!user.admin && !user.pw && !user.subject)
      await request(h, 'users', { id: userId, department: user.department, name: user.name, pass })
      const member = await page()
      await login(member, userId)
      await request(member, 'integrations', null, 403)
      const token = await request(member, 'token', {})
      const cfg = await request(h, 'integrations')
      const change = {
        source,
        revision: cfg.revision,
        sequence: sequence + 1,
        members: [{ uid: userId, subject: 'ext_' + marker, enabled: false }],
      }
      const { confirmation } = await request(h, 'integrations/directory', { batch: change })
      await request(h, 'integrations/directory', { batch: change, confirmation })
      assert.equal(sql("select count(*) from sessions where uid='" + userId + "'"), '0')
      await request(h, 'workspace', null, 401, { authorization: 'Bearer ' + token.token })
      await request(member, 'login', { uid: userId, pass }, 401)
      console.log(
        'PASS PostgreSQL source settings, mobile preview, directory confirmation, web and token revocation',
      )
    } finally {
      const config = await request(h, 'integrations')
      await request(h, 'integrations/sources', { revision: config.revision, sources: original.sources })
    }
  } else if (process.argv.includes('--reports')) {
    await request(h, 'users', { id: 'staff', name: '测试成员', pass })
    const member = await page()
    await login(member, 'staff')
    const project = 'report-' + randomBytes(6).toString('hex')
    const start = Date.parse('2025-06-10T09:00:00+08:00')
    const { id } = await request(h, 'meetings', {
      title: '试验排产验证',
      project_id: project,
      start,
      participants: ['staff'],
    })
    key = 'meetings/' + id
    await request(h, key + '/import', { text: '是否更换台架？决定延期。', consent: true })
    const draft = await waitReview(h, key)
    await request(h, key + '/publish', draft)
    const params = { project, period: 'month', date: '2025-06-10' }
    const url = 'reports?' + new URLSearchParams(params)
    const original = await request(h, url)
    assert.equal(original.current.total.personMs, null)
    // Fixture restricted to this synthetic meeting in the isolated ameet-check database.
    assert.match(id, /^[a-f0-9-]+$/)
    sql(`update meetings set body=body||jsonb_build_object('started',${start},'ended',${start + 3600000}) where id='${id}';
      insert into attendance_sessions(meeting_id,sid,subject_id,joined_ms,left_ms) values
       ('${id}','p1','pilot',${start},${start + 3600000}),('${id}','p2','staff',${start},${start + 1800000});`)
    const counted = await request(h, url)
    assert.equal(counted.current.total.personMs, 5400000)
    assert.equal((await request(member, url)).current.total.personMs, null)
    const snap = await request(h, 'reports/archive', params)
    await request(member, url + '&snapshot=' + snap.id, null, 404)
    await request(h, key + '/category', { rev: counted.current.rows[0].rev, category: '专项协调' })
    assert.equal((await request(h, url)).current.rows[0].category, '专项协调')
    assert.equal((await request(h, url + '&snapshot=' + snap.id)).current.rows[0].category, '生产运营')
    await request(h, 'reports/subscribe', { ...params, enabled: true })
    assert.equal((await request(h, url)).subscriptions.length, 1)
    await request(h, 'reports/subscribe', { ...params, enabled: false })
    assert.equal((await request(h, url)).subscriptions.length, 0)
    console.log(
      'PASS PostgreSQL project report, restricted person-hours, category edit, frozen private history and opt-in scheduling',
    )
  } else if (process.argv.includes('--memory')) {
    await request(h, 'users', { id: 'staff', name: '测试成员', pass })
    const member = await page()
    await login(member, 'staff')
    const project = 'review-pilot'
    const marker = '排产' + randomBytes(3).toString('hex')
    const publish = async (title, text, people = ['staff']) => {
      const { id, link } = await request(h, 'meetings', {
        title: marker + ' · ' + title,
        project_id: project,
        participants: people,
      })
      const url = 'meetings/' + id
      await request(h, url + '/import', { text, consent: true })
      const draft = await waitReview(h, url)
      await request(h, url + '/publish', draft)
      const result = await request(h, url)
      const decision = result.items.find((i) => i.kind === 'decision')
      if (decision)
        await request(member, url + '/sign-decision', {
          item_id: decision.id,
          confirm: true,
          rev: result.rev,
        })
      return { id, link, items: result.items }
    }
    const a = await publish('问题', marker + '是否延期？')
    const b = await publish('第一次决定', '决定' + marker + '改至周一。')
    const c = await publish('第二次决定', '决定' + marker + '改至周二。')
    const panel = (p) => p.getByRole('region', { name: '项目问题跟踪' })
    const open = async (p, m) => {
      await p.goto(m.link)
      const region = panel(p)
      await region.locator('.issueHeader').click()
      await region.getByLabel('搜索项目问题').fill(marker)
      const line = region.locator('.issueLine').first()
      await line.locator('summary').first().click()
      return line
    }
    for (const m of [b, c]) {
      const line = await open(h, m)
      await line.getByText(/建议关联/).waitFor()
      await line.getByLabel('关联本次会议条目').selectOption(m.items[0].id)
      await line.getByRole('button', { name: '确认关联' }).click()
      await line.locator('li').filter({ hasText: m.items[0].title }).waitFor()
    }
    const line = await open(member, { link: base + '/#/project/' + project })
    await line.getByText('3 场', { exact: true }).waitFor()
    await line.getByText('标记替代旧决策', { exact: true }).click()
    await line.getByLabel('要替代的已签认决策').selectOption({ index: 1 })
    member.once('dialog', (d) => d.accept())
    await line.getByRole('button', { name: '确认替代' }).click()
    await line.getByText('已被替代', { exact: true }).waitFor()
    const latest = await request(member, 'issues?project=' + project)
    const tracked = latest.find((x) => x.mid === a.id)
    assert.ok(tracked.updates.at(-1).replaces)
    assert.equal(sql("select count(*) from issue_events where issue_mid='" + a.id + "'"), '3')
    await member.setViewportSize({ width: 390, height: 844 })
    await member.screenshot({ path: '.cache/memory-mobile.png', fullPage: true })
    assert.ok(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const href = await line.locator('li a').first().getAttribute('href')
    await member.goto(base + '/' + href)
    await member.locator('.linkedItem').waitFor()
    await member.locator('#evidence .quote.active').waitFor()
    await h.goto(base + '/#/project/' + project)
    await panel(h).locator('.issueHeader').click()
    await panel(h).getByLabel('搜索项目问题').fill(marker)
    const root = panel(h).locator('.issueLine').first()
    await root.locator('summary').first().click()
    await root.getByText('已被替代', { exact: true }).waitFor()
    await h.screenshot({ path: '.cache/memory-desktop.png', fullPage: true })
    h.once('dialog', (d) => d.accept('已经交付'))
    await root.getByRole('button', { name: '关闭问题' }).click()
    await root.getByText('已关闭', { exact: true }).waitFor()
    console.log(
      'PASS PostgreSQL cross-meeting suggestions, three-meeting history, replacement, source deep link, close, mobile',
    )
  } else if (process.argv.includes('--review')) {
    await request(h, 'users', { id: 'staff', name: '测试成员', pass })
    const member = await page()
    await login(member, 'staff')
    const { id, link } = await request(h, 'meetings', {
      title: '排产调整签认验证',
      project_id: 'review-pilot',
      participants: ['staff'],
    })
    key = 'meetings/' + id
    await request(h, key + '/import', {
      text: '会议目的：解决排产冲突。\n议题：协作排程。\n张工：我认为先试用。\n李工：我们还没有决定是否购买。\n李工：决定开展内部测试。',
      consent: true,
    })
    const d = await waitReview(h, key)
    assert.deepEqual(
      d.items.map((i) => i.kind),
      ['purpose', 'topic', 'viewpoint', 'question', 'decision'],
    )
    await h.goto(link)
    const item = h.locator('.item').filter({ has: h.locator('input[aria-label="决策记录内容"]') })
    await item.locator('.referencePicker summary').click()
    const box = item.getByRole('checkbox').last()
    await box.uncheck()
    assert.ok(await h.getByRole('button', { name: '审核发布' }).isDisabled())
    await box.check()
    await h.getByRole('button', { name: '审核发布' }).click()
    await h.getByRole('button', { name: '确认发布并下发' }).click()
    await h.getByText('待授权人签认 · 尚未生效').waitFor()
    assert.equal(await h.getByRole('button', { name: '签认决策' }).count(), 0)
    await request(
      h,
      key + '/sign-decision',
      { confirm: true, rev: d.rev + 1, item_id: d.items.at(-1).id },
      403,
    )
    await member.goto(link)
    member.once('dialog', (dialog) => dialog.accept())
    await member.getByRole('button', { name: '签认决策' }).click()
    await h.locator('.decisionSigned').waitFor()
    assert.equal((await request(h, key)).items.at(-1).confirmation.by, 'staff')
    assert.equal(sql("select count(*) from item_evidence where meeting_id='" + id + "'"), '5')
    console.log('PASS evidence picker, publish guard, authorised signature and PostgreSQL evidence')
  } else if (process.argv.includes('--roles')) {
    await request(h, 'users', { id: 'staff', name: '测试成员', pass })
    const member = await page()
    await login(member, 'staff')
    const { id, link } = await request(h, 'meetings', {
      title: '项目协作与主持交接',
      participants: ['staff'],
    })
    key = 'meetings/' + id
    const action = async (p, name) => {
      try {
        await p.getByRole('button', { name, exact: true }).first().click()
      } catch (e) {
        console.log('Click failed', name)
        throw e
      }
    }
    const confirm = (p) => p.once('dialog', (dialog) => dialog.accept())
    const inRoom = async (p) => p.locator('.lk-control-bar').waitFor()
    await h.goto(link)
    assert.equal(await h.locator('.roles').count(), 0)
    await action(h, '开始会议')
    await inRoom(h)
    const dialog = (p) => p.getByRole('dialog')
    const isHost = (p) => p.locator('.roomRole').filter({ hasText: /^主持人$/ })
    const give = (p) => p.locator('.memberAction').first()
    await action(h, '离开')
    assert.ok(await dialog(h).getByRole('button', { name: '转交主持并离开' }).isDisabled())
    await action(h, '取消')
    await request(h, key + '/roles', { op: 'transfer', uid: 'staff', roleRev: 0 }, 409)
    await request(h, key + '/roles', { op: 'addCo', uid: 'staff', roleRev: 0 }, 400)
    await member.goto(link)
    await action(member, '进入会议')
    await inRoom(member)
    await member.getByTitle('成员与邀请').click()
    await action(member, '邀请')
    assert.equal(await dialog(member).getByText('生成访客链接').count(), 0)
    await member.keyboard.press('Escape')
    await request(h, 'users', { id: 'later', name: '后入会成员', pass })
    await request(member, key + '/invite', { participants: ['later'] })
    await request(member, key + '/guest', {}, 404)
    await request(member, key + '/roles', { op: 'transfer', uid: 'pilot', roleRev: 0 }, 403)
    await give(h).waitFor()
    await h.locator('.roomSide').screenshot({ path: '.cache/simple-members.png' })
    await give(h).click()
    await action(h, '设为主持人')
    await isHost(member).waitFor()
    await h.getByRole('button', { name: '结束会议' }).waitFor({ state: 'hidden' })
    await request(h, key + '/end', {}, 404)
    await request(h, key + '/note', { text: '已离任' }, 404)
    await member.locator('.roomSide textarea').fill('交接后记录会议事项')
    await action(member, '添加笔记')
    await member.locator('.roomSide p[id^=line-]').filter({ hasText: '交接后记录' }).waitFor()
    assert.equal((await request(h, key)).host, 'pilot')
    const roles = sql(
      "select user_id||'='||role from meeting_members where meeting_id='" + id + "' order by user_id",
    )
    assert.deepEqual(roles.split(/\r?\n/), ['later=member', 'pilot=member', 'staff=host'])
    console.log(
      'PASS member invite, guest link restrictions, avatar transfer and old chair privileges revoked',
    )
    await action(member, '离开')
    await dialog(member).getByRole('button', { name: '转交主持并离开' }).waitFor()
    await member.waitForFunction(() => document.querySelector('.handoff select')?.value === 'pilot')
    await dialog(member).screenshot({ path: '.cache/simple-leave.png' })
    await action(member, '取消')
    await isHost(member).waitFor()
    await action(member, '离开')
    await action(member, '转交主持并离开')
    await member.getByRole('button', { name: '进入会议' }).waitFor()
    await isHost(h).waitFor()
    console.log('PASS cancel and handoff before leaving')
    await action(member, '进入会议')
    await inRoom(member)
    await give(h).waitFor()
    const later = await page()
    await login(later, 'later')
    await later.goto(link)
    await action(later, '进入会议')
    await inRoom(later)
    await h.locator('.memberAction').nth(1).waitFor()
    await action(h, '离开')
    await dialog(h).locator('select').selectOption('later')
    await action(later, '离开')
    await dialog(h)
      .getByText(/对方已离线/)
      .waitFor()
    assert.ok(await dialog(h).getByRole('button', { name: '转交主持并离开' }).isDisabled())
    await action(h, '取消')
    await action(later, '进入会议')
    await inRoom(later)
    await h.locator('.memberAction').nth(1).waitFor()
    console.log('PASS no silent replacement on disconnect')
    const left = Date.now()
    await h.reload()
    await h.getByRole('button', { name: '进入会议' }).waitFor()
    await isHost(member).waitFor({ timeout: 100000 })
    const elapsed = Date.now() - left
    assert.ok(elapsed >= 60000)
    assert.equal((await request(member, key)).chair, 'staff')
    assert.equal((await request(later, key)).permissions.manage, false)
    console.log(
      'PASS earliest online internal member became host after',
      Math.round(elapsed / 1000),
      'seconds',
    )
    await action(h, '进入会议')
    await inRoom(h)
    assert.equal((await request(h, key)).permissions.manage, false)
    confirm(member)
    await action(member, '结束会议')
    const draft = await waitReview(h, key)
    assert.ok(draft.permissions.review)
    assert.equal((await request(later, key)).rows.length, 0)
    await request(later, key + '/draft', draft, 404)
    assert.ok(draft.audit.some((a) => a.action === '自动接管主持' && a.by === 'system'))
    await member.getByLabel('会议摘要').fill('最终主持人确认了本次交接')
    await action(member, '保存草稿')
    await member.getByText('草稿已保存').waitFor()
    await h.getByLabel('会议摘要').waitFor()
    await action(member, '审核发布')
    await action(member, '确认发布并下发')
    await h.getByText('导出纪要').waitFor()
    const result = await request(h, key)
    assert.equal(result.status, 'published')
    assert.equal(result.summary, '最终主持人确认了本次交接')
    assert.ok(result.audit.some((a) => a.action === '确认发布' && a.by === 'staff'))
    console.log('PASS no reclaim, creator and final host review, ordinary member isolated, actor audit')
  } else if (restored) {
    const m = (await request(h, 'meetings')).find((x) => x.status === 'published' && x.record)
    assert.ok(m)
    const detail = await request(h, 'meetings/' + m.id)
    assert.ok(detail.media.length)
    assert.ok(
      await h.evaluate(
        async (u) => (await (await fetch(u)).blob()).size > 44,
        '/api/meetings/' + m.id + '/audio/' + detail.media[0].id,
      ),
    )
    console.log('PASS restart: TLS, login, published meeting, authenticated audio')
  } else {
    const guest = await page()
    await request(guest, 'users', null, 401)
    await request(h, 'users', { id: 'staff', name: '测试成员', pass })
    const marker = randomBytes(10).toString('hex')
    const headers = { 'Idempotency-Key': marker }
    const input = {
      title: '内网双端验收',
      project_id: 'pilot-' + marker,
      participants: ['staff'],
      record: true,
    }
    const { id, link } = await request(h, 'meetings', input, 200, headers)
    assert.equal((await request(h, 'meetings', input, 200, headers)).id, id)
    key = 'meetings/' + id
    await request(h, key + '/invite', { participants: ['missing'] }, 400)
    const member = await page()
    await login(member, 'staff')
    await request(member, key + '/join', { consent: true }, 400)
    assert.equal(link, base + '/#/meeting/' + id)
    const info = async () => request(h, key + '/guest', {})
    const invalid = (await info()).link.split('/').pop()
    await request(h, key + '/guest', { revoke: true })
    await request(guest, 'guest/' + id, { code: invalid }, 404)
    const expired = (await info()).link.split('/').pop()
    sql("update meetings set body=jsonb_set(body,'{guest,expires}','0'::jsonb) where id='" + id + "'")
    await request(guest, 'guest/' + id, { code: expired }, 404)
    const invitation = await info()
    await guest.goto(invitation.link)
    await guest.getByText('等待主持人开始').waitFor()
    await h.goto(link)
    await h.locator('label.check input').check()
    await h.getByRole('button', { name: '开始会议' }).click()
    await h.locator('.lk-control-bar').waitFor()
    await guest.fill('[name=name]', '试点访客')
    await guest.locator('label.check input').check()
    await guest.getByRole('button', { name: '加入会议' }).click()
    await guest.locator('.lk-control-bar').waitFor()
    await member.goto(link)
    await member.locator('label.check input').check()
    await member.getByRole('button', { name: '进入会议' }).click()
    await member.locator('.lk-control-bar').waitFor()
    console.log('PASS member and guest, expiry, revoke, waiting, start, join and WSS')
    for (const p of [guest, h]) {
      await p.bringToFront()
      for (const kind of ['microphone', 'camera']) {
        await p
          .locator('button[data-lk-source=' + kind + ']')
          .first()
          .click()
        await p.waitForTimeout(1000)
      }
    }
    for (const p of [h, guest]) {
      await p.waitForFunction(async () => {
        const stats = await window.mediaStats()
        return (
          stats.some((s) => s.kind === 'video' && s.frames > 5) &&
          stats.some((s) => s.kind === 'audio' && s.samples > 16000)
        )
      })
      console.log(await p.evaluate(() => window.mediaStats()))
    }
    console.log('PASS two-way audio and video')
    await h.bringToFront()
    await h.locator('button[data-lk-source=screen_share]').first().click()
    await guest.waitForFunction(
      async () => (await window.mediaStats()).filter((s) => s.kind === 'video' && s.frames > 0).length >= 2,
    )
    console.log('PASS screen share')
    await member.context().setOffline(true)
    await member.waitForTimeout(2500)
    await member.context().setOffline(false)
    await member.waitForFunction(async () =>
      (await window.mediaStats()).some((s) => s.kind === 'audio' && s.samples > 0),
    )
    console.log('PASS member audio after network toggle')
    await h.locator('button[data-lk-source=screen_share]').first().click()
    await h.locator('.roomSide textarea').fill('决定试运行。测试成员明天负责提交报告。')
    await h.getByTitle('成员与笔记').click()
    await h.locator('.roomSide').waitFor({ state: 'hidden' })
    await h.getByTitle('成员与笔记').click()
    assert.match(await h.locator('.roomSide textarea').inputValue(), /决定试运行/)
    await h.getByText('添加笔记', { exact: true }).click()
    await h.locator('.roomSide p[id^=line-]').filter({ hasText: '决定试运行' }).first().waitFor()
    h.once('dialog', (d) => d.accept())
    await h.getByRole('button', { name: '结束会议' }).click()
    const m = await waitReview(h, key)
    if (process.argv.includes('--attendance')) {
      let detail
      for (let n = 0; n < 30; n++) {
        detail = await request(h, key)
        if (
          detail.attendance?.members.length === 2 &&
          !detail.attendance.incomplete &&
          detail.attendance.guestConnections
        )
          break
        await h.waitForTimeout(300)
      }
      assert.equal(detail.attendance.members.length, 2)
      assert.ok(detail.attendance.ms > 0 && detail.attendance.guestConnections >= 1)
      assert.equal(detail.attendance.incomplete, 0)
      assert.equal((await request(member, key)).attendance, undefined)
      assert.ok(
        +sql(
          "select count(*) from attendance_sessions where joined_event is not null and left_event is not null and meeting_id='" +
            id +
            "'",
        ) >= 3,
      )
      console.log('PASS signed LiveKit attendance events, reconnect and creator-only access')
    }
    assert.ok(m.media.length >= 2)
    assert.ok(m.rows.some((r) => r.source === 'note'))
    const search = async (p) =>
      (await request(p, 'meetings?q=' + encodeURIComponent('决定试运行'))).some((x) => x.id === id)
    assert.ok(await search(h))
    assert.equal(await search(member), false)
    const notice = (await request(member, 'workspace')).notices.find((n) => n.mid === id)
    assert.ok(notice)
    await request(member, 'seen', { id: notice.id })
    assert.equal((await request(member, 'workspace')).notices.find((n) => n.id === notice.id).read, true)
    console.log('PASS note retained, PG draft search permissions and notices')
    await h.locator('audio').first().waitFor({ state: 'attached' })
    await h
      .locator('audio')
      .first()
      .evaluate((a) => a.play())
    await h.waitForFunction(() => document.querySelector('audio').currentTime > 0.1)
    const task = {
      id: 'pilot-task',
      kind: 'task',
      title: '提交报告',
      owner: 'staff',
      due: '2027-01-01',
      refs: [m.rows.find((r) => r.source === 'note').id],
    }
    const draft = { rev: m.rev, items: [task], summary: '试点通过' }
    const responses = await Promise.all([1, 2].map(() => request(h, key + '/publish', draft, [200, 409])))
    assert.equal(responses.filter((r) => r.rev).length, 1)
    assert.equal(sql("select count(*) from tasks where meeting_id='" + id + "'"), '1')
    await request(guest, 'guest/' + id, { code: invitation.link.split('/').pop() }, 404)
    await request(h, key + '/join', { consent: true }, 400)
    console.log('PASS playback, concurrent publish, one task, end and deny re-entry')
    if (process.argv.includes('--attendance')) {
      const published = await request(h, key)
      const date = new Date(published.started + 8 * 3600000).toISOString().slice(0, 10)
      const path = 'reports?' + new URLSearchParams({ project: input.project_id, date, period: 'month' })
      const { current } = await request(h, path)
      assert.equal(current.total.people, 2)
      assert.equal(current.total.tasks, 1)
      if (new Date(published.ended + 8 * 3600000).toISOString().slice(0, 7) === date.slice(0, 7))
        assert.equal(current.total.personMs, published.attendance.ms)
      assert.equal((await request(member, path)).current.total.personMs, null)
      console.log('PASS signed LiveKit attendance matches published project report, guest excluded')
    }
    await member.goto(base)
    await request(member, key + '/guest', {}, 404)
    assert.equal((await request(member, key)).status, 'published')
    assert.ok(await search(member))
    const assigned = (await request(member, 'tasks')).find((t) => t.mid === id)
    assert.ok(assigned)
    const change = { revision: assigned.history.length, status: 'doing' }
    await request(member, 'tasks/' + assigned.id, change)
    await request(member, 'tasks/' + assigned.id, change, 409)
    console.log('PASS published transcript search and stale task protection')
    const audio = await request(h, 'meetings', { title: '中文语音测试', useAI: true })
    await h.evaluate(
      async ({ id, clip }) => {
        const f = new FormData()
        f.append('audio', await (await fetch('data:audio/wav;base64,' + clip)).blob(), 'sample.wav')
        f.append('consent', 'true')
        const r = await fetch('/api/meetings/' + id + '/import', { method: 'POST', body: f })
        if (!r.ok) throw Error('audio upload ' + r.status)
      },
      { id: audio.id, clip: fs.readFileSync('.cache/0.wav').toString('base64') },
    )
    const result = await waitReview(h, 'meetings/' + audio.id)
    assert.ok(result.rows.length && result.summary)
    console.log('PASS ASR', result.rows.length, result.engine)
    assert.match(result.engine, /Qwen/)
  }
} catch (e) {
  if (h) console.log(await h.evaluate(() => window.mediaStats()).catch(() => null))
  if (key && h) await request(h, key + '/end', {}, [200, 400]).catch(() => {})
  console.error(
    e.message.split('\n')[0].slice(0, 140),
    e.stack
      .split('\n')
      .find((l) => l.includes('lan.mjs:'))
      ?.split('lan.mjs:')
      .pop(),
  )
  process.exitCode = 1
} finally {
  await browser.close()
}
