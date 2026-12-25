import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { media } from './config.ts'
import { wav } from './audio.ts'
import { measured, requireOK, resolveProfile, type Profile } from './models.ts'
import { z } from 'zod'

const pending = new Map<string, AbortController>()
const transcript = z.object({ text: z.string().max(10000).trim() })
export const stopAudio = (mid: string) => pending.get(mid)?.abort()
async function recognize(
  profile: Profile,
  bytes: Buffer<ArrayBuffer>,
  operation: string,
  signal?: AbortSignal,
) {
  return measured(
    profile,
    operation,
    async () => {
      const form = new FormData()
      form.set(
        'file',
        new Blob([wav(bytes.length) as unknown as BlobPart, bytes], { type: 'audio/wav' }),
        'segment.wav',
      )
      form.set('model', profile.model)
      form.set('language', 'zh')
      form.set('response_format', 'json')
      const timeout = AbortSignal.timeout(60000)
      const r = await fetch(profile.url, {
        method: 'POST',
        body: form,
        redirect: 'error',
        headers: { authorization: 'Bearer ' + profile.key },
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      })
      requireOK(r)
      const data = transcript.safeParse(await r.json())
      if (!data.success) throw Error('模型转写结果格式无效')
      return data.data.text
    },
    Math.round(bytes.length / 32),
  )
}
// A probe contains only silence. It never touches a meeting recording.
export const probeASR = (profile: Profile) => recognize(profile, Buffer.alloc(32000), '连接测试')
type AudioMeeting = { id: string; record: boolean; status: string; modelPlan: { audio: { ref: string } } }
type Track = { id: string; speaker: string; offset: number }
export async function cloudSegment(m: AudioMeeting, track: Track, from: number, to: number) {
  const profile = resolveProfile('asr', m.modelPlan.audio.ref)
  const begin = Math.round(from * 16000),
    end = Math.round(to * 16000)
  if (end <= begin) return []
  if (!m.record || end - begin > 16000 * 30) throw Error('模型音频范围无效')
  const bytes = Buffer.alloc((end - begin) * 2)
  const fd = fs.openSync(path.join(media, track.id + '.wav'), 'r')
  try {
    if (fs.readSync(fd, bytes, 0, bytes.length, 44 + 2 * begin) !== bytes.length)
      throw Error('无法读取完整音频分段')
  } finally {
    fs.closeSync(fd)
  }
  const abort = new AbortController()
  pending.set(m.id, abort)
  try {
    const text = await recognize(profile, bytes, m.status === 'live' ? '实时转写' : '会后转写', abort.signal)
    return text
      ? [
          {
            id: randomUUID(),
            text,
            speaker: track.speaker,
            source: 'audio',
            track: track.id,
            at: Math.round((track.offset + from) * 100) / 100,
          },
        ]
      : []
  } finally {
    if (pending.get(m.id) === abort) pending.delete(m.id)
  }
}
