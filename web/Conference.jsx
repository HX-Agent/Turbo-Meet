import React, { useState, useEffect } from 'react'
import { Track } from 'livekit-client'
import {
  GridLayout,
  ParticipantTile,
  VideoTrack,
  RoomAudioRenderer,
  TrackToggle,
  MediaDeviceMenu,
  LayoutContextProvider,
  useCreateLayoutContext,
  usePinnedTracks,
  useTracks,
  useParticipants,
  StartAudio,
  useChat,
  useConnectionState,
  useLocalParticipant,
  useMaybeTrackRefContext,
} from '@livekit/components-react'
import {
  MessageSquareText,
  PanelLeftClose,
  Captions,
  Users,
  Sparkles,
  Mic,
  MicOff,
  VideoOff,
  X,
} from 'lucide-react'
import { useApp } from './common'

const { Camera, ScreenShare, Microphone } = Track.Source

function initials(name = '') {
  const s = String(name).trim()
  if (!s) return '员'
  return s.length <= 2 ? s : s.slice(-2)
}

function Tile({ trackRef: propTrackRef }) {
  const ctxTrackRef = useMaybeTrackRefContext()
  const trackRef = propTrackRef || ctxTrackRef
  if (!trackRef?.participant) return null
  const p = trackRef.participant
  const isScreen = trackRef.source === ScreenShare
  const pub = trackRef.publication
  const hasVideo = isScreen
    ? !!pub?.track && !pub.isMuted
    : !!pub?.track && !pub.isMuted && p.isCameraEnabled
  const micOn = p.isMicrophoneEnabled
  const speaking = p.isSpeaking
  const label = p.name || p.identity

  return (
    <ParticipantTile trackRef={trackRef} className={hasVideo ? 'hasVideoTile' : 'camOffTile'}>
      {hasVideo ? (
        <VideoTrack trackRef={trackRef} />
      ) : (
        <div className={'camOffCard' + (speaking ? ' speaking' : '')}>
          <div className="camOffAvatar" aria-hidden="true">
            {initials(label)}
          </div>
          <div className="camOffName">{label}</div>
          <div className="camOffMeta">
            <span className={micOn ? 'micOn' : 'micOff'}>
              {micOn ? <Mic size={13} /> : <MicOff size={13} />}
              {micOn ? (speaking ? '正在发言' : '麦克风已开') : '已静音'}
            </span>
            <span className="camBadge">
              <VideoOff size={13} />
              未开启摄像头
            </span>
          </div>
        </div>
      )}
      <div className="tileTag">
        {micOn ? <Mic size={12} /> : <MicOff size={12} className="mutedIcon" />}
        <span>
          {label}
          {isScreen ? ' · 屏幕共享' : p.isLocal ? ' · 我' : ''}
        </span>
      </div>
    </ParticipantTile>
  )
}

export default function Conference({
  rows = [],
  captionsOn = false,
  onToggleCaptions,
  sideTab = '',
  onSelectSide,
  hasSide = false,
}) {
  const { toast } = useApp()
  const state = useConnectionState()
  const layout = useCreateLayoutContext()
  const participants = useParticipants()
  const tracks = useTracks([
    { source: Camera, withPlaceholder: true },
    { source: ScreenShare, withPlaceholder: false },
  ])
  const screens = tracks.filter((t) => t.source === ScreenShare)
  const pin = usePinnedTracks(layout)?.[0]
  const chosen =
    pin &&
    tracks.find((t) => t.participant.identity === pin.participant.identity && pin.source === t.source)
  const active = chosen || screens[0]
  const { chatMessages, send, isSending } = useChat()
  const [open, setOpen] = useState(false),
    [seen, setSeen] = useState(0)
  const { isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant()
  useEffect(() => {
    if (open) setSeen(chatMessages.length)
  }, [open, chatMessages.length])
  const error = () => toast('无法启用设备，请检查浏览器授权和系统设置')
  const latestCaptions = rows.slice(-2)
  const unreadChat = chatMessages.length > seen ? chatMessages.length - seen : 0

  return (
    <LayoutContextProvider value={layout}>
      <div className="videoArea">
        {state !== 'connected' && (
          <div className="rtcStatus">{state === 'connecting' ? '正在连接…' : '正在重新连接…'}</div>
        )}
        <div className="gridArea">
          {active ? (
            <div className="spotlight">
              <Tile trackRef={active} />
              {tracks.length > 1 && (
                <div className="film">
                  {tracks
                    .filter((t) => t !== active)
                    .map((t) => (
                      <Tile trackRef={t} key={t.participant.identity + t.source} />
                    ))}
                </div>
              )}
            </div>
          ) : (
            <GridLayout tracks={tracks}>
              <Tile />
            </GridLayout>
          )}
        </div>

        {captionsOn && (
          <div className="movieCaptionWrap" role="region" aria-live="polite" aria-label="电影式实时字幕">
            <div className="movieCaption">
              <button
                type="button"
                className="captionClose"
                title="隐藏屏幕字幕"
                aria-label="隐藏屏幕字幕"
                onClick={onToggleCaptions}
              >
                <X size={14} />
              </button>
              {latestCaptions.length ? (
                latestCaptions.map((r) => (
                  <p key={r.id} className="movieCaptionLine">
                    <span className="movieCaptionSpeaker">{r.speaker}</span>
                    <span className="movieCaptionText">{r.text}</span>
                  </p>
                ))
              ) : (
                <p className="movieCaptionEmpty">实时字幕已开启 · 等待发言或主持人笔记…</p>
              )}
            </div>
          </div>
        )}

        <div className="lk-control-bar">
          <div className="lk-button-group">
            <TrackToggle source={Microphone} onDeviceError={error} title="麦克风">
              <span>{isMicrophoneEnabled ? '静音' : '麦克风'}</span>
            </TrackToggle>
            <div className="lk-button-group-menu">
              <MediaDeviceMenu kind="audioinput" />
            </div>
          </div>
          <div className="lk-button-group">
            <TrackToggle source={Camera} onDeviceError={error} title="摄像头">
              <span>{isCameraEnabled ? '关闭视频' : '摄像头'}</span>
            </TrackToggle>
            <div className="lk-button-group-menu">
              <MediaDeviceMenu kind="videoinput" />
            </div>
          </div>
          {navigator.mediaDevices?.getDisplayMedia && (
            <TrackToggle source={ScreenShare} title="共享屏幕" onDeviceError={error}>
              <span>{isScreenShareEnabled ? '停止共享' : '共享屏幕'}</span>
            </TrackToggle>
          )}
          {hasSide && (
            <button
              type="button"
              title={captionsOn ? '关闭屏幕字幕' : '开启屏幕字幕'}
              aria-pressed={captionsOn}
              className={'lk-button' + (captionsOn ? ' active' : '')}
              onClick={onToggleCaptions}
            >
              <Captions size={18} />
              <span>字幕</span>
            </button>
          )}
          {hasSide && (
            <button
              type="button"
              title="参会成员"
              aria-pressed={sideTab === 'members'}
              className={'lk-button' + (sideTab === 'members' ? ' active' : '')}
              onClick={() => onSelectSide('members')}
            >
              <Users size={18} />
              <span>成员 ({participants.length})</span>
            </button>
          )}
          <button
            type="button"
            title="聊天"
            aria-pressed={open}
            className={'lk-button' + (open ? ' active' : '')}
            onClick={() => setOpen(!open)}
          >
            <MessageSquareText size={18} />
            <span>聊天</span>
            {unreadChat > 0 && <em className="ctrlBadge">{unreadChat}</em>}
          </button>
          {hasSide && (
            <button
              type="button"
              title="AI 纪要与字幕"
              aria-pressed={sideTab === 'ai'}
              className={'lk-button' + (sideTab === 'ai' ? ' active' : '')}
              onClick={() => onSelectSide('ai')}
            >
              <Sparkles size={18} />
              <span>AI 纪要</span>
            </button>
          )}
          <StartAudio label="开启声音" />
        </div>

        {open && (
          <div className="liveChat">
            <div className="row">
              <b>会议聊天</b>
              <button title="收起聊天" className="icon" onClick={() => setOpen(false)}>
                <PanelLeftClose />
              </button>
            </div>
            <div className="chatScroll">
              {chatMessages.map((msg, i) => (
                <p key={i}>
                  <small>{msg.from?.name}</small>
                  {msg.message}
                </p>
              ))}
            </div>
            <form
              className="inline"
              onSubmit={async (e) => {
                e.preventDefault()
                const f = e.currentTarget
                const s = f.elements.content.value.trim()
                if (s) {
                  try {
                    await send(s)
                    f.reset()
                  } catch {
                    toast('发送失败')
                  }
                }
              }}
            >
              <input name="content" placeholder="会内消息，不保存" maxLength={500} />
              <button disabled={isSending}>发送</button>
            </form>
          </div>
        )}
        <RoomAudioRenderer />
      </div>
    </LayoutContextProvider>
  )
}
