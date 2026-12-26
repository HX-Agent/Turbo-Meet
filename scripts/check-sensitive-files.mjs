import { execFileSync } from 'node:child_process'

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'buffer' })
  .toString()
  .split('\0')
  .filter(Boolean)
const forbidden = /(^|\/)(\.env(?:\..*)?|.*\.(?:key|pem|p12|sqlite|db|wav|zip|docx))$/i
const found = tracked.filter((name) => forbidden.test(name) && !/^deploy\/\.env\.server\.example$/.test(name))
if (found.length) throw Error('禁止提交敏感或运行文件：\n' + found.join('\n'))
console.log(`敏感文件扫描通过，共检查 ${tracked.length} 个已跟踪文件`)
