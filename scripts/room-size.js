import {
  Room,
  RoomEvent,
  TrackSource,
  AudioSource,
  LocalAudioTrack,
  AudioFrame,
  TrackPublishOptions,
} from '@livekit/rtc-node'

import { open, grant, close } from '../server/live.js'
import { relay } from '../server/loopback.js'
import { cfg } from '../server/config.ts'
import { randomUUID } from 'node:crypto'
if (cfg.lk !== 'ws://127.0.0.1:7880' || !cfg.demo) throw Error('仅本机体验环境可运行')
relay()
const m = { id: randomUUID(), record: false },
  rooms = []
const count = 20
try {
  await open(m)
  for (let i = 0; i < count; i++) {
    const room = new Room(),
      peer = { room, subs: new Set() }
    const uid = 'test-' + i
    const { url, token } = await grant(m, uid, uid)
    room.on(RoomEvent.TrackSubscribed, (track, pub, user) => peer.subs.add(user.identity))
    await room.connect(url, token)
    rooms.push(peer)
  }
  console.log('Connected', rooms.length)
  const streams = await Promise.all(
    rooms.slice(0, 2).map(async ({ room }, i) => {
      const source = new AudioSource(16000, 1)
      const track = LocalAudioTrack.createAudioTrack('sample-' + i, source)
      const options = new TrackPublishOptions()
      options.source = TrackSource.SOURCE_MICROPHONE
      await room.localParticipant.publishTrack(track, options)
      return source
    }),
  )
  const timer = Date.now()
  while (Date.now() - timer < 7500) {
    const frame = new AudioFrame(
      Int16Array.from({ length: 320 }, (_, i) => Math.sin((i * Math.PI) / 16) * 3000),
      16000,
      1,
      320,
    )
    await Promise.all(streams.map((s) => s.captureFrame(frame)))
  }
  await wait(500)
  const complete = rooms.filter(
    ({ room, subs }, i) => subs.size === (i < 2 ? 1 : 2) && room.remoteParticipants.size === 19,
  )
  console.log(
    '20-party local check. Participants with full roster and expected subscriptions:',
    complete.length,
    '/',
    count,
  )
  if (complete.length !== count) throw Error('missing peers')
  await Promise.all(rooms.map((p) => p.room.disconnect()))
  await close(m.id)
  process.exit(0)
} catch (e) {
  console.error(e.message)
  await close(m.id).catch(() => {})
  process.exit(1)
}
