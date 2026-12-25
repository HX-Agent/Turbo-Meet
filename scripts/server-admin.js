import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { cfg } from '../server/config.ts'
if (!cfg.serverMode) throw Error('仅容器内执行')
const { db, atomic, all, put, password, check } = await import('../server/db.js')
const [id, name] = process.argv.slice(2)
async function prompt() {
  if (!process.stdin.isTTY) throw Error('请在交互终端运行')
  let silent = false
  const output = new Writable({
    write(chunk, encoding, cb) {
      if (!silent) process.stdout.write(chunk)
      cb()
    },
  })
  const rl = createInterface({ input: process.stdin, output, terminal: true })
  try {
    silent = true
    process.stdout.write('请输入管理员密码（至少 12 位）: ')
    const a = await rl.question('')
    process.stdout.write('\n再次输入: ')
    const b = await rl.question('')
    process.stdout.write('\n')
    check(a === b, '两次输入不同')
    return a
  } finally {
    rl.close()
  }
}
try {
  check(
    /^[a-zA-Z0-9_-]{1,64}$/.test(id || '') &&
      !/^(guest-|rec-|system$|office$|constructor$|__proto__$|prototype$)/.test(id) &&
      name?.trim() &&
      name.length <= 40,
    '请指定管理员 ID 和姓名',
  )
  check(!(await all('user')).length, '数据库已有账号')
  const pass = await prompt()
  check(pass.length >= 12 && pass.length <= 128, '密码应为 12 至 128 位')
  await atomic(async () => {
    check(!(await all('user')).length, '数据库已有账号')
    await put('user', { id, name, admin: true, pw: password(pass), department: '', aliases: [] })
  })
  console.log('管理员已创建')
} catch (e) {
  console.error(e.status ? e.message : '初始化失败，请检查数据库')
  process.exitCode = 1
} finally {
  await db.close()
}
