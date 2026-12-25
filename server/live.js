import { RoomServiceClient, AccessToken, ParticipantInfo_State } from 'livekit-server-sdk'
import { cfg, media, hasLK, hasASR } from './config.ts'
import fs from 'node:fs'
import path from 'node:path'
import { atomic, check, id, now, get, update, enqueue, audit } from './db.js'
import { wav } from './audio.js'
const active = new Map()
export const finishRecordings = () => Promise.allSettled([...active.values()].map((stop) => stop()))
// PCM16 mono at 16 kHz. Prefer a speech pause to an arbitrary fixed cut.
export function captionBoundary() {
  let elapsed = 0,
    quiet = 0,
    hasVoice = false
  return (samples) => {
    let sum = 0
    for (const value of samples) sum += value * value
    const voice = sum > samples.length * 170 * 170
    elapsed += samples.length
    quiet = voice ? 0 : quiet + samples.length
    hasVoice ||= voice
    if (elapsed < 16000 * 15 && !(hasVoice && quiet >= 12800)) return false
    elapsed = quiet = 0
    hasVoice = false
    return true
  }
}
export const running = (mid) => active.has(mid)
export const service = () => new RoomServiceClient(cfg.lk.replace(/^ws/, 'http'), cfg.key, cfg.secret)
// Server timestamps are int64. A stable ID tie-breaker also handles older servers with second precision.
const joinedMs = (p) => Number(p.joinedAtMs) || Number(p.joinedAt) * 1000 || Infinity
export const onlineIds = (participants) =>
  new Set(
    participants
      .filter(
        (p) =>
          p.state === ParticipantInfo_State.ACTIVE &&
          !p.identity.startsWith('rec-') &&
          !p.identity.startsWith('guest-'),
      )
      .sort(
        (a, b) =>
          joinedMs(a) - joinedMs(b) || (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0),
      )
      .map((p) => p.identity),
  )
export async function grant(m, uid, name, rec = false) {
  check(hasLK(), '尚未配置 LiveKit', 503)
  const token = new AccessToken(cfg.key, cfg.secret, { identity: uid, name, ttl: '3m' })
  token.addGrant({
    room: m.id,
    roomJoin: true,
    canPublish: !rec,
    canPublishData: !rec,
    canSubscribe: true,
    hidden: rec,
    recorder: rec,
  })
  return { token: await token.toJwt(), url: rec ? cfg.lk : cfg.publicLK || cfg.lk }
}
export async function open(m) {
  check(hasLK(), '尚未配置 LiveKit', 503)
  await service().createRoom({
    name: m.id,
    maxParticipants: m.record ? 21 : 20,
    emptyTimeout: 600,
    departureTimeout: 120,
  })
  if (m.record) await capture(m)
}
export async function close(mid) {
  const dispose = active.get(mid)
  if (dispose) await dispose()
  try {
    await service().deleteRoom(mid)
  } catch (err) {
    if (!/not found|does not exist/i.test(err.message)) throw err
  }
}
async function capture(m) {
  const { Room, RoomEvent, AudioStream, TrackKind } = await import('@livekit/rtc-node')
  const room = new Room(),
    streams = new Set()
  let stopped = false
  async function finish() {
    if (stopped) return
    stopped = true
    active.delete(m.id)
    for (const stop of [...streams]) stop()
    await room.disconnect()
  }
  room.on(RoomEvent.Disconnected, async () => {
    if (stopped) return
    void finish().catch(() => {})
    const current = await get('meeting', m.id)
    if (current?.status === 'live') {
      current.recordError = '录音已中断，请主持人结束会议并检查已保存的音轨'
      await update(current, false)
      await audit(m.id, 'system', '录音中断')
    }
  })
  room.on(RoomEvent.TrackSubscribed, async (track, pub, user) => {
    if (track.kind !== TrackKind.KIND_AUDIO || stopped) return
    const reader = new AudioStream(track, { sampleRate: 16000, numChannels: 1 }).getReader()
    const boundary = captionBoundary()
    let file,
      fd,
      bytes = 0,
      chunk = 0,
      done = false
    function end() {
      if (done) return
      done = true
      streams.delete(end)
      reader.cancel().catch(() => {})
      if (fd !== undefined) {
        try {
          fs.writeSync(fd, wav(bytes), 0, 44, 0)
        } finally {
          fs.closeSync(fd)
        }
      }
    }
    streams.add(end)
    async function read() {
      try {
        while (!done) {
          const { value, done: closed } = await reader.read()
          if (closed || done) break
          if (!file) {
            await atomic(async () => {
              const current = await get('meeting', m.id)
              if (done || !current || current.status !== 'live') return
              file = {
                id: id(),
                speaker: user.name || user.identity,
                offset: (now() - current.started) / 1000,
                uid: user.identity,
              }
              fd = fs.openSync(path.join(media, file.id + '.wav'), 'wx')
              fs.writeSync(fd, wav(0))
              current.media.push(file)
              await update(current, false)
            })
            if (done || !file) break
          }
          const buf = Buffer.from(value.data.buffer, value.data.byteOffset, value.data.byteLength)
          fs.writeSync(fd, buf)
          bytes += buf.length
          if (boundary(value.data)) {
            fs.writeSync(fd, wav(bytes), 0, 44, 0)
            const to = bytes / 32000
            if (hasASR() || m.modelPlan?.audio)
              await enqueue(m.id, 'caption', { track: file, from: chunk, to })
            chunk = to
          }
        }
      } finally {
        end()
      }
    }
    read().catch(async () => {
      const cur = await get('meeting', m.id)
      if (cur) {
        cur.recordError = '音轨写入异常，请检查磁盘空间'
        await update(cur, false)
      }
    })
  })
  const { url, token } = await grant(m, 'rec-' + id(), 'AMeet 录音', true)
  try {
    await room.connect(url, token, { autoSubscribe: true })
    active.set(m.id, finish)
  } catch (e) {
    await finish().catch(() => {})
    throw e
  }
}
export async function moderate(m, uid, op) {
  check(uid !== (m.chair || m.host) && !uid.startsWith('rec-'), '不能管理此成员')
  const s = service()
  if (op === 'remove') await s.removeParticipant(m.id, uid)
  else {
    const { tracks } = await s.getParticipant(m.id, uid)
    for (const t of tracks) if (t.type === 0) await s.mutePublishedTrack(m.id, uid, t.sid, true)
  }
}
