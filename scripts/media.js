import { adapter } from '../server/loopback.js'
import { spawnSync } from 'node:child_process'
const result = spawnSync('docker', ['compose', 'up', '-d'], {
  stdio: 'inherit',
  env: { ...process.env, AMEET_ICE: adapter || '127.0.0.1' },
})
process.exitCode = result.status ?? 1
