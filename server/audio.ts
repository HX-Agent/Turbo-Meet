import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cfg, media, modelFile, hasASR } from './config.ts'

type AudioFile = { path: string; format: string }
type AudioTrack = { id: string; speaker: string; offset: number }
type RecognizerStream = {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
}
type Recognizer = {
  createStream(): RecognizerStream
  decodeAsync(stream: RecognizerStream): Promise<{ text: string }>
}
type RecognizerApi = {
  OfflineRecognizer: new (config: unknown) => Recognizer
}

export function wav(bytes: number): Buffer {
  const b = Buffer.alloc(44)
  b.write('RIFF')
  b.writeUInt32LE(36 + bytes, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16000, 24)
  b.writeUInt32LE(32000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(bytes, 40)
  return b
}
export async function convert(file: AudioFile, output: string): Promise<void> {
  const { default: ffmpeg } = await import('@ffmpeg-installer/ffmpeg')
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpeg.path,
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-f',
        file.format,
        '-i',
        file.path,
        '-t',
        '14401',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-vn',
        '-f',
        's16le',
        'pipe:1',
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 240000 },
    )
    const dest = fs.createWriteStream(output, { flags: 'wx' })
    dest.on('error', reject)
    dest.write(wav(0))
    proc.stdout.pipe(dest, { end: false })
    proc.once('error', reject)
    proc.on('close', (code) =>
      dest.end(() => {
        const size = dest.bytesWritten - 44
        if (code || size < 3200 || size > 14400 * 32000) return reject(new Error('无法读取音频或超过四小时'))
        const fd = fs.openSync(output, 'r+')
        try {
          fs.writeSync(fd, wav(size), 0, 44, 0)
        } finally {
          fs.closeSync(fd)
        }
        resolve()
      }),
    )
  })
}
let recognizer: Recognizer | undefined
// Share one native recognizer. Queue individual utterances so a long recording
// can yield to another meeting without running overlapping native decodes.
let decoding = Promise.resolve()
async function decode(samples: Float32Array): Promise<{ text: string }> {
  if (!recognizer) {
    const { default: api } = await import('sherpa-onnx-node')
    const typedApi = api as unknown as RecognizerApi
    recognizer = new typedApi.OfflineRecognizer({
      modelConfig: {
        paraformer: { model: modelFile() },
        tokens: path.join(cfg.model, 'tokens.txt'),
        provider: 'cpu',
        numThreads: 2,
      },
    })
  }
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate: 16000 })
  return recognizer.decodeAsync(stream)
}
export async function transcribe(track: AudioTrack, from = 0, to = Infinity) {
  if (!hasASR()) throw Error('缺少本地中文转写模型，请安装后重试')
  const file = path.join(media, track.id + '.wav')
  const len = Math.min((fs.statSync(file).size - 44) / 32000, to)
  const fd = fs.openSync(file, 'r'),
    rows = []
  try {
    let pos = from
    while (pos < len - 0.12) {
      const buf = Buffer.alloc(Math.floor(Math.min(22, len - pos) * 16000) * 2)
      const size = fs.readSync(fd, buf, 0, buf.length, 44 + Math.round(pos * 16000) * 2)
      if (!size) break
      const samples = Float32Array.from(new Int16Array(buf.buffer, 0, size / 2), (s) => s / 32768)
      let start = -1,
        last = 0,
        n = samples.length
      for (let i = 0; i < samples.length; i += 320) {
        let energy = 0
        for (let j = i; j < Math.min(samples.length, i + 320); j++) energy += samples[j] ** 2
        if (energy > 0.008) {
          if (start === -1) start = i
          last = i
        }
        if (start >= 0 && i - last > 10000 && i > 32000) {
          n = i
          break
        }
      }
      if (start !== -1 && last - start >= 1600) {
        const begin = Math.max(0, start - 2400)
        const current = decoding.then(() => decode(samples.slice(begin, Math.min(last + 4800, n))))
        decoding = current.then(
          () => {},
          () => {},
        )
        const result = await current
        if (result.text.trim())
          rows.push({
            id: randomUUID(),
            text: result.text.trim(),
            speaker: track.speaker,
            source: 'audio',
            track: track.id,
            at: Math.round((track.offset + pos + begin / 16000) * 100) / 100,
          })
      }
      pos += n / 16000
    }
    return rows
  } finally {
    fs.closeSync(fd)
  }
}
