import fs from 'node:fs'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  Room,
  TrackSource,
  AudioSource,
  LocalAudioTrack,
  AudioFrame,
  TrackPublishOptions,
} from '@livekit/rtc-node'

import { relay } from '../server/loopback.js'
import { open, grant, close } from '../server/live.js'
import { get, id, update } from '../server/db.js'
import { media } from '../server/config.ts'
import { convert, transcribe } from '../server/audio.js'
const m = {
  id: id(),
  title: 'test',
  participants: [],
  host: 'internal',
  record: true,
  status: 'live',
  started: Date.now(),
  media: [],
  rev: 0,
}
if (!process.env.DATA_DIR.includes('.cache')) throw Error('Run in isolated test directory')
relay()
try {
  await update(m)
  await open(m)
  const room = new Room()
  const { url, token } = await grant(m, 'sample', '公开测试音频')
  await room.connect(url, token)
  const source = new AudioSource(16000, 1)
  const track = LocalAudioTrack.createAudioTrack('mic', source)
  const options = new TrackPublishOptions()
  options.source = TrackSource.SOURCE_MICROPHONE
  await room.localParticipant.publishTrack(track, options)
  await wait(1200)
  const out = path.join(media, 'sample.wav')
  await convert({ path: '.cache/0.wav', format: 'wav' }, out)
  const pcm = fs.readFileSync(out).subarray(44)
  for (let i = -32000; i < pcm.length + 32000; i += 320) {
    const samples = new Int16Array(160)
    if (i >= 0 && i + 320 <= pcm.length) samples.set(new Int16Array(pcm.buffer, pcm.byteOffset + i, 160))
    await source.captureFrame(new AudioFrame(samples, 16000, 1, 160))
  }
  await wait(1400)
  await room.disconnect()
  await close(m.id)
  const saved = get('meeting', m.id)
  assert.ok(saved.media.length)
  const rows = await transcribe(saved.media[0])
  console.log(
    'LiveKit · ' + saved.media.length + ' track(s)',
    rows.map((r) => r.text),
  )
  assert.ok(rows.some((r) => r.text.includes('研究')))
  process.exit(0)
} catch (e) {
  console.error(e.message)
  await close(m.id).catch(() => {})
  process.exit(1)
}
