import fs from 'node:fs'
import path from 'node:path'
import { diarize, diarizationStatus } from '../server/diarization.ts'

const input = process.argv[2]
const status = diarizationStatus()
if (!input || input === '--status') {
  console.log(JSON.stringify({ status }, null, 2))
  process.exit(status.available ? 0 : 2)
}

function readPcm16(file) {
  const bytes = fs.readFileSync(file)
  if (
    bytes.length < 44 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE'
  )
    throw Error('只接受 WAV 文件')
  const channels = bytes.readUInt16LE(22)
  const sampleRate = bytes.readUInt32LE(24)
  const bits = bytes.readUInt16LE(34)
  const dataOffset = bytes.indexOf(Buffer.from('data'), 36)
  if (channels !== 1 || sampleRate !== 16000 || bits !== 16 || dataOffset < 0)
    throw Error('评测音频必须是 16kHz、单声道、16-bit PCM WAV')
  const size = bytes.readUInt32LE(dataOffset + 4)
  const start = dataOffset + 8
  const end = Math.min(bytes.length, start + size)
  if (end <= start || (end - start) % 2) throw Error('WAV 数据段无效')
  return {
    sampleRate,
    samples: Float32Array.from(
      new Int16Array(bytes.buffer, bytes.byteOffset + start, (end - start) / 2),
      (value) => value / 32768,
    ),
  }
}

try {
  if (!status.available) throw Error('缺少说话人分离模型，请先放入 segmentation.onnx 和 embedding.onnx')
  const { sampleRate, samples } = readPcm16(path.resolve(input))
  const started = Date.now()
  const segments = await diarize(samples, sampleRate)
  console.log(
    JSON.stringify(
      {
        input: path.basename(input),
        duration: samples.length / sampleRate,
        elapsedMs: Date.now() - started,
        segments,
      },
      null,
      2,
    ),
  )
} catch (error) {
  console.error(error instanceof Error ? error.message : '说话人分离评测失败')
  process.exitCode = 1
}
