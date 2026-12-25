import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { execFileSync } from 'node:child_process'
const [base, ip, host = ip, port = '443', tcp = '8081', udp = '8082'] = process.argv.slice(2)
if (
  !base ||
  !path.isAbsolute(base) ||
  !isIPv4(ip) ||
  !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
  !/^[a-zA-Z0-9.-]+$/.test(host) ||
  ![port, tcp, udp].every((n) => /^\d+$/.test(n) && +n > 0 && +n < 65536) ||
  +port === +tcp
)
  throw Error('请指定绝对运行目录、物理网卡私网 IPv4 和有效主机名、端口')
const root = path.resolve(base).replaceAll('\\', '/')
const env = root + '/config/server.env'
if (root===path.parse(root).root || /[\r\n#$]/.test(root) ||
   (!fs.existsSync(env) && fs.existsSync(root) && fs.readdirSync(root).length))
 throw Error('首次部署请选择独立空目录，避免修改已有资料的访问权限')
if (fs.existsSync(env)) process.loadEnvFile(env)
for (const dir of ['secrets', 'config', 'media', 'models', 'backups'])
  fs.mkdirSync(root + '/' + dir, { recursive: true, mode: 0o700 })
if (process.platform === 'win32') {
  const sid = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true })
    .toString()
    .match(/S-1-[\d-]+/)[0]
  execFileSync(
    'icacls.exe',
    [
      path.resolve(root),
      '/inheritance:r',
      '/grant:r',
      '*' + sid + ':(OI)(CI)F',
      '*S-1-5-18:(OI)(CI)F',
      '*S-1-5-32-544:(OI)(CI)F',
    ],
    { windowsHide: true },
  )
}
const key = (name) => {
  const file = root + '/secrets/' + name
  if (!fs.existsSync(file)) {
    if (fs.existsSync(env)) throw Error('已有实例缺少密钥 ' + name + '，请恢复备份')
    fs.writeFileSync(file, randomBytes(36).toString('hex'), { mode: 0o600, flag: 'wx' })
  }
  return fs.readFileSync(file, 'utf8').trim()
}
key('db_owner')
key('db_app')
const url = host + (port === '443' ? '' : ':' + port)
const values = {
  SERVER_ROOT: root,
  LAN_IP: ip,
  MEET_HOST: host,
  HTTPS_PORT: port,
  BASE_URL: 'https://' + url,
  LIVEKIT_PUBLIC_URL: 'wss://' + url,
  RTC_TCP: tcp,
  RTC_UDP: udp,
  RETENTION_DAYS: process.env.RETENTION_DAYS || 30,
  LOCAL_AI: process.env.LOCAL_AI === 'true',
}
if (process.getuid) {
  values.APP_UID = process.getuid()
  values.APP_GID = process.getgid()
}
fs.writeFileSync(
  root + '/secrets/livekit.yaml',
  `port: 7880
logging:
  level: warn
room:
  auto_create: false
rtc:
  node_ip: ${ip}
  use_external_ip: false
  use_ice_lite: true
  tcp_port: ${tcp}
  udp_port: ${udp}
webhook:
  api_key: ${key('lk_key')}
  urls:
    - http://api:3860/internal/livekit
keys:
  ${key('lk_key')}: ${key('lk_secret')}
`,
  { mode: 0o600 },
)
fs.writeFileSync(
  env,
  Object.entries(values)
    .map(([k, v]) => k + '=' + v + '\n')
    .join(''),
  { mode: 0o600 },
)
console.log('已配置', env, values.BASE_URL)
