import React, { useState } from 'react'
import { Handoff, canTakeOver } from './Roles'
import { LiveKitRoom, useParticipants } from '@livekit/components-react'
import VideoConference from './Conference'
import MeetingAgent from './MeetingAgent'
import SoloIdleGuard from './SoloIdleGuard'
import '@livekit/components-styles'
import './room.css'
import { MicOff, UserMinus, UserPlus, PanelRight } from 'lucide-react'
import { useApp, api, stamp, useLeaveGuard, Avatar } from './common'
const roomOptions = {
  videoCaptureDefaults: { resolution: { width: 960, height: 540, frameRate: 24 } },
  publishDefaults: { videoCodec: 'vp8', simulcast: false },
}
function Side({ m, hidden, note, setNote, choose }) {
  const participants = useParticipants()
  const { run, setPanel, busy } = useApp()
  const { manage } = m.permissions
  const { text, requestId } = note
  const [limit, setLimit] = useState(80)
  const locate = (refs) => {
    const id = refs[0]
    const index = m.rows.findIndex((r) => r.id === id)
    if (index < 0) return
    setLimit((n) => Math.max(n, m.rows.length - index))
    requestAnimationFrame(() => document.getElementById('line-' + id)?.scrollIntoView({ block: 'center' }))
  }
  const cmd = (op, uid) => run(() => api('meetings/' + m.id + '/moderate', { uid, op }))
  return (
    <section className="roomSide" hidden={hidden}>
      <div className="row">
        <b>成员 · {participants.length}</b>
        {m.permissions.invite && (
          <button onClick={() => setPanel({ invite: true })}>
            <UserPlus />
            邀请
          </button>
        )}
      </div>
      {participants.map((p) => (
        <div className="line roomMember" key={p.identity}>
          {manage && canTakeOver(m, p) ? (
            <button
              type="button"
              className="memberAction grow"
              aria-label={'设为主持人 · ' + p.name}
              title="设为主持人"
              disabled={busy}
              onClick={() => choose(p.identity)}
            >
              <Avatar uid={p.identity} />
              <span className="grow">
                {p.name}
                <small>设为主持人</small>
              </span>
            </button>
          ) : (
            <span className="grow">
              {p.name}
              <small>
                {p.identity.startsWith('guest-')
                  ? '访客'
                  : p.identity === (m.chair || m.host)
                    ? '主持人'
                    : '参会人'}
                {p.isLocal ? ' · 我' : ''}
              </small>
            </span>
          )}
          {manage && !p.isLocal && p.identity !== (m.chair || m.host) && !p.identity.startsWith('rec-') && (
            <>
              <button className="icon" title="静音" onClick={() => cmd('mute', p.identity)}>
                <MicOff />
              </button>
              <button
                title="移出会议"
                className="icon"
                onClick={() => confirm('确定移出该成员？') && cmd('remove', p.identity)}
              >
                <UserMinus />
              </button>
            </>
          )}
        </div>
      ))}
      {!manage && text.trim() && (
        <>
          <p className="hint">主持权限已变更，请复制保存尚未提交的笔记。</p>
          <textarea readOnly value={text} />
          <button onClick={() => setNote({ text: '' })}>清空本页笔记</button>
        </>
      )}
      {manage && (
        <>
          <h3>主持人笔记</h3>

          <textarea
            value={text}
            rows={3}
            placeholder="记录决定或行动项…"
            maxLength={3000}
            onChange={(e) => setNote({ text: e.target.value, requestId: crypto.randomUUID() })}
          />
          <button
            disabled={busy || !text.trim()}
            onClick={() =>
              run(async () => {
                await api('meetings/' + m.id + '/note', { text, requestId })
                setNote((current) => (current.requestId === requestId ? { text: '' } : current))
              })
            }
          >
            添加笔记
          </button>
          <MeetingAgent compact key={m.id + ':' + m.liveAI} m={m} onEvidence={locate} />
          <h3>字幕与笔记</h3>
          {m.record && <small>本地分段识别，结束时补齐尾段</small>}
          {m.rows
            .slice(-limit)
            .reverse()
            .map((r) => (
              <p id={'line-' + r.id} key={r.id}>
                <small>
                  {stamp(r.at)} {r.speaker}
                </small>
                {r.text}
              </p>
            ))}
          {m.rows.length > limit && (
            <button className="text" onClick={() => setLimit((n) => n + 80)}>
              查看更早的字幕与笔记
            </button>
          )}
        </>
      )}
    </section>
  )
}
export default function Room({ room, m, leave }) {
  const { run, toast, user, busy } = useApp()
  const host = m.permissions?.manage
  const [note, setNote] = useState({ text: '' })
  const dirty = !!note.text.trim()
  const hasSide = !!m.permissions
  const [handoff, choose] = useState(null)
  useLeaveGuard(dirty)
  const [side, setSide] = useState(host && innerWidth > 850)
  React.useEffect(() => {
    if (!host) choose(null)
    else if (innerWidth > 850) setSide(true)
  }, [host])
  const end = () => {
    if (confirm((dirty ? '当前笔记尚未添加，结束后将丢失。' : '') + '结束所有人的会议并生成草稿？'))
      run(async () => {
        await api('meetings/' + m.id + '/end', {})
        leave()
      })
  }
  return (
    <div className="stage">
      <header className="row">
        <b>{m.title}</b>
        <div className="inline">
          {m.permissions && (
            <span className="roomRole" role="status">
              {host ? '主持人' : '主持人 · ' + user(m.chair || m.host).name}
            </span>
          )}
          {m.record && <span className="record">{m.recordError ? '录音中断' : '● 录音转写中'}</span>}
          {hasSide && (
            <button
              className="icon"
              title={host ? '成员与笔记' : '成员与邀请'}
              aria-expanded={side}
              onClick={() => setSide(!side)}
            >
              <PanelRight />
            </button>
          )}
          {host && (
            <button className="danger" disabled={busy} onClick={end}>
              结束会议
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => {
              if (host) choose('')
              else if (!dirty || confirm('你还有未添加的笔记，确定放弃并离开？')) leave()
            }}
          >
            离开
          </button>
        </div>
      </header>
      <LiveKitRoom
        token={room.token}
        serverUrl={room.url}
        options={roomOptions}
        connect
        audio={false}
        video={false}
        onDisconnected={leave}
        onError={(e) => toast(e.message)}
        data-lk-theme="default"
        className="liveBody"
      >
        <div className="conference">
          <VideoConference />
        </div>
        {hasSide && <Side m={m} hidden={!side} note={note} setNote={setNote} choose={choose} />}
        <SoloIdleGuard m={m} host={host} leave={leave} />
        {host && handoff !== null && (
          <Handoff m={m} initial={handoff} close={() => choose(null)} leave={leave} end={end} dirty={dirty} />
        )}
      </LiveKitRoom>
    </div>
  )
}
