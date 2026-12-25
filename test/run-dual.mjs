// Only manage the pre-provisioned LAN test stack. Never touch the pilot stack or its volumes.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import assert from 'node:assert/strict'

const envFile = 'D:/AMeet-Server-Test/config/server.env'
const settings = parseEnv(readFileSync(envFile, 'utf8'))
const required = {
  SERVER_ROOT: 'D:/AMeet-Server-Test',
  BASE_URL: 'https://192.168.100.122:8443',
  LAN_IP: '192.168.100.122',
  HTTPS_PORT: '8443',
  RTC_TCP: '8181',
  RTC_UDP: '8182',
}
for (const [key, value] of Object.entries(required)) {
  assert.equal(settings[key], value, 'Unexpected test environment ' + key)
}
const dc = (...args) =>
  execFileSync(
    'docker',
    ['compose', '--env-file', envFile, '-p', 'ameet-check', '-f', 'compose.server.yaml', ...args],
    { windowsHide: true, encoding: 'utf8', env: { ...process.env, ...settings } },
  ).trim()
const running = dc('ps', '--status', 'running', '--services')
if (running && running.split(/\s+/).sort().join(',') !== 'api,gateway,livekit,postgres') {
  throw Error('The ameet-check stack is only partially running. Check docker compose ps.')
}
try {
  if (!running) dc('up', '-d', '--no-build', '--wait', '--wait-timeout', '90')
  const run = spawnSync(process.execPath, ['test/dual-lan.mjs'], { stdio: 'inherit', windowsHide: true })
  if (run.error) throw run.error
  process.exitCode = run.status ?? 1
} finally {
  if (!running) dc('stop')
}
