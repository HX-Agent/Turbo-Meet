// Entirely local UI walkthrough using synthetic input and a loopback HTTP stub.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
fs.mkdirSync('.cache', { recursive: true })
Object.assign(process.env, {
  HOST: '127.0.0.1',
  DEMO: 'false',
  BASE_URL: 'http://127.0.0.1:3860',
  DATA_DIR: fs.mkdtempSync(path.resolve('.cache/models-demo-')),
  TASK_API: '',
  WEBHOOK_URL: '',
  LLM_URL: '',
  MODEL_PROFILES_FILE: '',
  LOCAL_AI: 'false',
})
const { app } = await import('../server/api.js')
const { cfg } = await import('../server/config.ts')
const { put, db, userToken, all } = await import('../server/db.js')
const { wav } = await import('../server/audio.js')
const { tick } = await import('../server/jobs.js')
let calls = 0
const stub = createServer(async (req, res) => {
  let bytes = []
  for await (const b of req) bytes.push(b)
  calls++
  if (req.url === '/speech') return res.end(JSON.stringify({ text: '试验台已完成点检。' }))
  const data = JSON.parse(JSON.parse(Buffer.concat(bytes)).messages[1].content)
  const result = data.test ? { ok: true } : { summary: '试验台点检完成。', items: [] }
  res.end(
    JSON.stringify({
      usage: { prompt_tokens: 152, completion_tokens: 30 },
      choices: [{ message: { content: JSON.stringify(result) } }],
    }),
  )
})
stub.listen(0, '127.0.0.1')
await once(stub, 'listening')
const remote = 'http://127.0.0.1:' + stub.address().port
cfg.profiles = [
  { id: 'chat', kind: 'llm', model: 'chat-v1', label: '模拟文字服务', url: remote + '/chat', key: 'demo' },
  { id: 'audio', kind: 'asr', model: 'asr-v1', label: '模拟转写服务', url: remote + '/speech', key: 'demo' },
]
await put('user', { id: 'admin1', name: '测试管理员', aliases: [], admin: true })
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
cfg.base = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1040 } })
  p.setDefaultTimeout(7000)
  const errors = []
  p.on('pageerror', (e) => {
    console.log(e.message)
    errors.push(e.message)
  })
  p.on('dialog', (d) => d.accept())
  await p.context().addCookies([{ name: 'ameet', value: await userToken('admin1'), url: cfg.base }])
  const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
  const settings = async () => {
    await p.goto(cfg.base + '/#/settings')
    await click('AI 模型管理 ＋')
    await p.getByLabel('会中增量分析').waitFor()
  }
  await settings()
  for (const [kind, label] of [
    ['语音转写', '模拟转写服务'],
    ['文字分析', '模拟文字服务'],
  ]) {
    await p.getByLabel('云端' + kind, { exact: true }).selectOption({ index: 1 })
    await click('测试云端' + kind)
    await p.getByText(label + ' · 响应校验通过').waitFor()
  }
  await click('保存模型设置')
  await p.getByText('已保存，新建会议使用新配置').waitFor()
  await p.goto(cfg.base + '/#/')
  await click('导入记录')
  await p.getByPlaceholder('例如，项目进度协调会').fill('测试项目')
  const silence = Buffer.alloc(32000)
  await p
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'blank.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.concat([wav(silence.length), silence]),
    })
  const audio = p.getByLabel(/使用云端转写/),
    text = p.getByLabel(/允许会后向/)
  assert.ok(!(await audio.isChecked()) && !(await text.isChecked()))
  await audio.check()
  await text.check()
  await p.getByLabel(/我已获得资料处理授权/).check()
  await click('生成纪要草稿')
  assert.equal(calls, 2)
  await p.getByLabel(/已获得音频外发授权/).check()
  await click('生成纪要草稿')
  await p.getByText('正在整理会议').waitFor()
  await tick('media')
  await p.getByText('审核发布').waitFor()
  assert.equal(calls, 4)
  assert.equal(all('meeting')[0].summary, '试验台点检完成。')
  await settings()
  await p.locator('.modelUsage').first().waitFor()
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await p.evaluate(() => window.scrollTo(0, 0))
  await p.screenshot({ path: '.cache/models-desktop.png', fullPage: true })
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await p.screenshot({ path: '.cache/models-mobile.png', fullPage: true })
  await p.route(
    '**/api/models',
    async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      delete json.recent[0].at_ms
      await route.fulfill({ response, json })
    },
    { times: 1 },
  )
  await click('重新载入')
  await p.getByText('模型管理数据格式异常，请检查服务版本后重新载入').waitFor()
  assert.equal(await p.locator('.modelUsage').count(), 2)
  await click('重新载入')
  await p.locator('.models details summary').click()
  assert.equal(await p.locator('.models details p').count(), 4)
  assert.deepEqual(errors, [])
  console.log(
    'PASS local model console, safe probes, opt-in audio import, analysis, metering, desktop and mobile',
  )
} finally {
  await browser.close()
  server.close()
  stub.close()
  db.close()
}
