import fs from 'node:fs'
import { createHash } from 'node:crypto'

const server = process.env.MODEL_HUB || 'https://huggingface.co'
const chinese = 'csukuangfj/sherpa-onnx-paraformer-zh-small-2024-03-09/resolve/main/'
fs.mkdirSync('models', { recursive: true })
fs.mkdirSync('.cache', { recursive: true })
async function sha(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
async function install(src, file, len, digest) {
  if (fs.existsSync(file) && (await sha(file)) === digest) return console.log('已校验', file)
  const url = server + '/' + src
  const chunkSize = 8 * 1024 * 1024
  const dir = '.cache/' + digest.slice(0, 10)
  fs.mkdirSync(dir, { recursive: true })
  const files = Array.from({ length: Math.ceil(len / chunkSize) }, (_, i) => dir + '/' + i)
  let cursor = 0
  async function download() {
    while (cursor < files.length) {
      const i = cursor++,
        part = files[i],
        start = chunkSize * i,
        end = Math.min(start + chunkSize, len) - 1
      if (fs.existsSync(part) && fs.statSync(part).size === end - start + 1) continue
      for (let j = 0; ; j++) {
        try {
          const resp = await fetch(url, {
            headers: { Range: 'bytes=' + start + '-' + end },
            signal: AbortSignal.timeout(120000),
          })
          if (resp.status !== 206 && !(resp.ok && len <= chunkSize)) {
            await resp.body?.cancel()
            throw Error('模型下载 HTTP ' + resp.status)
          }
          const buf = Buffer.from(await resp.arrayBuffer())
          if (buf.length !== end - start + 1) throw Error('模型分段不完整')
          fs.writeFileSync(part, buf)
          if (i % 10 === 0) console.log(file, i + 1, '/', files.length)
          break
        } catch (e) {
          if (j >= 4) throw e
          await delay(1500 * (j + 1))
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, download))
  const dest = file + '.download'
  const fd = fs.openSync(dest, 'w')
  try {
    for (const part of files) fs.writeFileSync(fd, fs.readFileSync(part))
  } finally {
    fs.closeSync(fd)
  }
  if ((await sha(dest)) !== digest) throw Error('模型校验失败，未安装 ' + file)
  fs.renameSync(dest, file)
  for (const part of files) fs.unlinkSync(part)
  console.log('已安装', file)
}
await install(
  chinese + 'tokens.txt',
  'models/tokens.txt',
  75352,
  '4b2d964e18b9cf139b473003b6698fb2ed9a2a5ec55b93daa677b28f578897aa',
)
await install(
  chinese + 'model.int8.onnx',
  'models/model.int8.onnx',
  81828675,
  '3ef6c19369b912f7caf3cef8e545c5ccd1a33d9d7ec792a46668dc41c4b229ec',
)
await install(
  chinese + 'test_wavs/0.wav',
  '.cache/0.wav',
  179646,
  '668bf8df51a10027b84d5d8816a1ce11ae93545538dc05cfe2aa6811d399c250',
)
if (process.argv.includes('--llm'))
  await install(
    'Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    'models/qwen.gguf',
    1117320736,
    '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
  )
