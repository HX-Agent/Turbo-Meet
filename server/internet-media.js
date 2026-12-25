import {
  Room,
  RoomEvent,
  AudioSource,
  AudioStream,
  LocalAudioTrack,
  AudioFrame,
  VideoSource,
  VideoStream,
  VideoBufferType,
  VideoFrame,
  LocalVideoTrack,
  TrackPublishOptions,
  TrackKind,
  TrackSource,
} from '@livekit/rtc-node'
import sharp from 'sharp'
import { WebSocket } from 'ws'

// Only the local bridge joins LiveKit. A guest never receives a LiveKit token.
// WebSocket binary records have a two-byte header (1 = PCM16, 2 = JPEG, track number).
const rate = 16000
const width = 480,
  height = 270
export async function connectMedia(ws, grant) {
  const room = new Room()
  const readers = new Map(),
    sources = new Map()
  let closed = false,
    alive = true,
    nextId = 0,
    encoding = false,
    lastFrame = 0
  let packets = 0,
    controls = 0,
    pending = 0,
    commands = Promise.resolve()
  const send = (value) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(Buffer.isBuffer(value) ? value : JSON.stringify(value))
  }
  const tick = setInterval(() => {
    if (!alive) return ws.terminate()
    alive = false
    ws.ping()
  }, 20000)
  const reset = setInterval(() => {
    packets = controls = 0
  }, 1000)
  ws.on('pong', () => {
    alive = true
  })
  function cancel(track) {
    const sub = readers.get(track)
    if (!sub) return
    readers.delete(track)
    sub.reader.cancel().catch(() => {})
    send({ drop: sub.id })
  }
  async function cleanup() {
    if (closed) return
    closed = true
    clearInterval(tick)
    clearInterval(reset)
    for (const track of readers.keys()) cancel(track)
    await room.disconnect().catch(() => {})
    for (const { track } of sources.values()) await track.close().catch(() => {})
    sources.clear()
  }
  ws.on('close', cleanup)
  room.on(RoomEvent.Disconnected, () => ws.close(4003, '会议已结束或连接已断开'))
  const roster = () => send({ people: [...room.remoteParticipants.values()].map((p) => p.name || '成员') })
  room.on(RoomEvent.ParticipantConnected, roster)
  room.on(RoomEvent.ParticipantDisconnected, roster)
  room.on(RoomEvent.TrackUnsubscribed, cancel)
  room.on(RoomEvent.TrackMuted, (pub, p) => {
    if (p.identity === room.localParticipant?.identity && pub.kind === TrackKind.KIND_AUDIO) {
      send({ muted: true })
    }
    const sub = readers.get(pub.track)
    if (sub) send({ hide: sub.id })
  })
  room.on(RoomEvent.TrackSubscribed, (track, pub, p) => {
    if (closed) return
    const audio = track.kind === TrackKind.KIND_AUDIO
    const reader = (
      audio
        ? new AudioStream(track, { sampleRate: rate, numChannels: 1, frameSizeMs: 20 })
        : new VideoStream(track)
    ).getReader()
    const id = nextId++ % 256
    readers.set(track, { reader, id })
    const screen = pub.source === TrackSource.SOURCE_SCREENSHARE
    send({ track: id, audio, name: (p.name || '成员') + (screen ? ' · 共享屏幕' : '') })
    let last = 0,
      busy = false
    async function consume() {
      while (!closed) {
        const { value, done } = await reader.read()
        if (done || closed) break
        if (pub.muted || ws.bufferedAmount > 180000) continue
        if (audio) {
          send(
            Buffer.concat([
              Buffer.from([1, id]),
              Buffer.from(value.data.buffer, value.data.byteOffset, value.data.byteLength),
            ]),
          )
        } else if (!busy && Date.now() - last >= (screen ? 250 : 120) && ws.bufferedAmount < 48000) {
          // Always drain video frames, even when JPEG encoding or the network falls behind.
          busy = true
          last = Date.now()
          const frame = value.frame.convert(VideoBufferType.RGBA)
          sharp(Buffer.from(frame.data), { raw: { width: frame.width, height: frame.height, channels: 4 } })
            .resize({
              width: screen ? 960 : width,
              height: screen ? 540 : height,
              fit: 'inside',
              withoutEnlargement: true,
            })
            .jpeg({ quality: screen ? 70 : 50 })
            .toBuffer()
            .then((data) => {
              if (readers.has(track) && !pub.muted && ws.bufferedAmount < 64000)
                send(Buffer.concat([Buffer.from([2, id]), data]))
            })
            .catch(() => {})
            .finally(() => {
              busy = false
            })
        }
      }
    }
    consume()
      .catch(() => {})
      .finally(() => cancel(track))
  })
  await room.connect(grant.url, grant.token, { autoSubscribe: true })
  if (closed) return room.disconnect()
  const me = room.localParticipant
  async function toggle(kind, enabled) {
    const current = sources.get(kind)
    if (closed || !!current === enabled) return
    if (!enabled) {
      sources.delete(kind)
      await me.unpublishTrack(current.sid)
      await current.track.close()
      return
    }
    const mic = kind === 'mic'
    const source = mic ? new AudioSource(rate, 1, 120) : new VideoSource(width, height)
    const track = mic
      ? LocalAudioTrack.createAudioTrack('mic', source)
      : LocalVideoTrack.createVideoTrack('camera', source)
    const opts = new TrackPublishOptions()
    opts.source = mic ? TrackSource.SOURCE_MICROPHONE : TrackSource.SOURCE_CAMERA
    try {
      const pub = await me.publishTrack(track, opts)
      if (closed) return track.close()
      sources.set(kind, { track, source, sid: pub.sid })
    } catch (e) {
      await track.close()
      throw e
    }
  }
  async function video(data, entry) {
    if (encoding || Date.now() - lastFrame < 95 || data[2] !== 255 || data[3] !== 216) return
    lastFrame = Date.now()
    encoding = true
    try {
      const rgba = await sharp(data.subarray(2), { limitInputPixels: width * height, failOn: 'error' })
        .resize(width, height)
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer()
      if (!closed && sources.get('cam') === entry && rgba.length === width * height * 4)
        entry.source.captureFrame(new VideoFrame(rgba, width, height, VideoBufferType.RGBA))
    } finally {
      encoding = false
    }
  }
  ws.on('message', (data, binary) => {
    if (closed) return
    if (++packets > 140) return ws.close(4004, '传输过快，请重新加入')
    if (!binary) {
      if (++controls > 10 || data.length > 20) return ws.close(4004)
      const [kind, state] = data.toString().split(' ')
      if (!['mic', 'cam'].includes(kind) || !['on', 'off'].includes(state)) return
      commands = commands
        .then(() => toggle(kind, state === 'on'))
        .catch(() => ws.close(4005, '设备连接失败，请重新加入'))
    } else if (data[0] === 1 && data.length === 642 && sources.has('mic') && pending < 8) {
      const pcm = new Int16Array(data.buffer.slice(data.byteOffset + 2, data.byteOffset + 642))
      pending++
      sources
        .get('mic')
        .source.captureFrame(new AudioFrame(pcm, rate, 1, 320))
        .catch(() => {})
        .finally(() => pending--)
    } else if (data[0] === 2 && sources.has('cam')) {
      video(data, sources.get('cam')).catch(() => {})
    }
  })
  send({ joined: true })
  roster()
}
