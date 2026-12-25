import React, { useState, useEffect } from 'react'
import { Track } from 'livekit-client'
import {
  GridLayout,
  ParticipantTile,
  RoomAudioRenderer,
  TrackToggle,
  MediaDeviceMenu,
  LayoutContextProvider,
  useCreateLayoutContext,
  usePinnedTracks,
  useTracks,
  StartAudio,
  useChat,
  useConnectionState,
  useLocalParticipant,
} from '@livekit/components-react'
import { MessageSquareText, PanelLeftClose } from 'lucide-react'
import { useApp } from './common'
const { Camera, ScreenShare, Microphone } = Track.Source
export default function Conference() {
  const { toast } = useApp()
  const state = useConnectionState()
  const layout = useCreateLayoutContext()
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
  return (
    <LayoutContextProvider value={layout}>
      <div className="videoArea">
        {state !== 'connected' && (
          <div className="rtcStatus">{state === 'connecting' ? '正在连接…' : '正在重新连接…'}</div>
        )}
        <div className="gridArea">
          {active ? (
            <div className="spotlight">
              <ParticipantTile trackRef={active} />
              {tracks.length > 1 && (
                <div className="film">
                  {tracks
                    .filter((t) => t !== active)
                    .map((t) => (
                      <ParticipantTile trackRef={t} key={t.participant.identity + t.source} />
                    ))}
                </div>
              )}
            </div>
          ) : (
            <GridLayout tracks={tracks}>
              <ParticipantTile />
            </GridLayout>
          )}
        </div>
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
          <button title="聊天" className="lk-button" onClick={() => setOpen(!open)}>
            <MessageSquareText />
            <span>聊天</span>
            {chatMessages.length > seen && chatMessages.length - seen}
          </button>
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
