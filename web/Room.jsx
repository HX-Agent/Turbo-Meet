import React, { useState, useEffect } from 'react'
import { Handoff, canTakeOver } from './Roles'
import { LiveKitRoom, useParticipants } from '@livekit/components-react'
import VideoConference from './Conference'
import '@livekit/components-styles'
import './room.css'
import './agent.css'
import {
  MicOff,
  UserMinus,
  UserPlus,
  Sparkles,
  RotateCw,
  ArrowUp,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Captions,
  Users,
  X,
} from 'lucide-react'
import { useApp, api, kinds, stamp, time, useLeaveGuard, Avatar } from './common'

const roomOptions = {
  videoCaptureDefaults: { resolution: { width: 960, height: 540, frameRate: 24 } },
  publishDefaults: { videoCodec: 'vp8', simulcast: false },
}

const QUICK_QUESTIONS = [
  '会议要点',
  '有哪些决定',
  '行动项',
  '未决问题',
  '项目未完任务',
  '上次会议决定了什么',
]

function AiCaptionsPanel({ m, note, setNote, captionsOn, onToggleCaptions }) {
  const { run, busy, user, toast } = useApp()
  const manage = !!m.permissions?.manage
  const ready = !!(m.liveAI && m.useAI && !m.aiLocal)
  const preview = m.preview
  const rows = m.rows || []
  const byId = new Map(rows.map((r) => [r.id, r]))
  const path = 'meetings/' + m.id + '/agent/'

  const [refreshing, setRefreshing] = useState(false)
  const [question, setQuestion] = useState('')
  const [cloud, setCloud] = useState(false)
  const [pending, setPending] = useState(false)
  const [answer, setAnswer] = useState(null)
  const [error, setError] = useState(null)
  const [captionsExpanded, setCaptionsExpanded] = useState(false)
  const [highlightId, setHighlightId] = useState('')
  const [limit, setLimit] = useState(80)

  const { text, requestId } = note

  async function refresh() {
    setRefreshing(true)
    try {
      await api(path + 'preview', {})
    } catch (e) {
      toast(e.message)
    } finally {
      setRefreshing(false)
    }
  }

  async function ask(q, remote = false) {
    if (pending || !q.trim()) return
    setPending(true)
    setError(null)
    try {
      const data = await api(path + 'ask', { question: q.trim(), cloud: remote })
      setAnswer({ ...data, question: q.trim() })
      setQuestion((cur) => (cur === q ? '' : cur))
    } catch (e) {
      setError({ message: e.message, q, remote })
    } finally {
      setPending(false)
    }
  }

  function locate(refs) {
    const id = refs?.[0]
    if (!id) return
    const index = rows.findIndex((r) => r.id === id)
    if (index >= 0) setLimit((n) => Math.max(n, rows.length - index))
    setCaptionsExpanded(true)
    setHighlightId(id)
    requestAnimationFrame(() => {
      document.getElementById('line-' + id)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  return (
    <div className="aiPanelStack">
      {/* 上方：实时纪要 */}
      <section className="roomCard roomSummaryCard" aria-label="实时纪要">
        <div className="roomCardHead">
          <span className="roomCardTitle">
            <Sparkles size={15} />
            <b>实时纪要</b>
          </span>
          {manage ? (
            <button
              type="button"
              className="text compactBtn"
              disabled={
                busy ||
                refreshing ||
                preview?.running ||
                !rows.length ||
                (preview?.pending === 0 && !preview?.error)
              }
              onClick={refresh}
            >
              <RotateCw size={13} />
              {refreshing || preview?.running ? '整理中' : '立即整理'}
            </button>
          ) : (
            <span className="roomSubBadge">实时同步</span>
          )}
        </div>
        <small className="roomMetaLine">
          {ready ? '云端联合分析' : '本地规则提取'} ·{' '}
          {preview?.updated
            ? '更新于 ' + time(preview.updated) + '，已处理 ' + preview.through + ' 段'
            : rows.length
              ? manage
                ? '已有 ' + rows.length + ' 段记录，可点「立即整理」'
                : '已有 ' + rows.length + ' 段记录，等待实时整理'
              : '等待发言字幕或主持人笔记'}
        </small>
        {!!preview?.pending && !!preview?.updated && (
          <small className="roomMetaLine">还有 {preview.pending} 段新增内容待整理</small>
        )}
        {preview?.error && <p className="warn roomCompactWarn">{preview.error}</p>}
        <div className="roomSummaryBody">
          {preview?.analysis ? (
            <>
              {preview.analysis.summary && <p className="roomSummaryText">{preview.analysis.summary}</p>}
              {preview.analysis.items
                ?.filter((i) => i.state !== 'omit')
                .map((i) => (
                  <button
                    type="button"
                    className="agentEntry"
                    key={i.id}
                    onClick={() => locate(i.refs)}
                  >
                    <b>
                      {i.kind === 'decision' ? '待确认决策' : kinds[i.kind]}
                      {i.state === 'hold' ? ' · 待核对' : ''}
                    </b>{' '}
                    {i.title}
                    {i.kind === 'task' && (
                      <small>
                        {user(i.owner).name} · {i.due || '日期待定'}
                      </small>
                    )}
                    {i.refs?.[0] && (
                      <small>定位原话 · {stamp(byId.get(i.refs[0])?.at)}</small>
                    )}
                  </button>
                ))}
            </>
          ) : (
            <p className="roomMutedEmpty">
              {rows.length
                ? '实时纪要整理后将展示在这里，你也可以直接在下方 AI 问答中提问。'
                : '会议开始发言或记录笔记后，实时要点会展示在这里。'}
            </p>
          )}
          {manage && m.modelPlan?.audio && (
            <div className="roomModelOps">
              {m.audioPaused && <p className="warn">云端转写已暂停，会后将重试未完成音频。</p>}
              <button
                type="button"
                className="text"
                disabled={busy}
                onClick={() => {
                  if (confirm('停止发送音频？剩余录音仅在本地转写。'))
                    run(() => api(path + 'stop-audio', {}))
                }}
              >
                停止云端转写
              </button>
            </div>
          )}
          {manage && m.useAI && !m.aiLocal && (
            <div className="roomModelOps">
              <button
                type="button"
                className="text"
                disabled={busy}
                onClick={() => {
                  if (confirm('停止本场云端问答、定时分析和会后模型整理？'))
                    run(() => api(path + 'stop', {}))
                }}
              >
                停止本场模型分析
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 中间：AI 问答（上问下答） */}
      <section className="roomCard roomQaCard" aria-label="AI 问答">
        <div className="roomCardHead">
          <span className="roomCardTitle">
            <b>AI 问答</b>
          </span>
          <small>{!ready || !cloud ? '本地检索' : '云端问答'}</small>
        </div>

        <div className="agentChoices roomQuickRow">
          {QUICK_QUESTIONS.map((q) => (
            <button type="button" key={q} disabled={pending} onClick={() => ask(q)}>
              {q}
            </button>
          ))}
        </div>

        <form
          className="roomQaForm"
          onSubmit={(e) => {
            e.preventDefault()
            ask(question, ready && cloud)
          }}
        >
          <input
            aria-label="向 AI 提问"
            placeholder="输入问题，回答显示在下方…"
            value={question}
            maxLength={400}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button
            type="submit"
            className="primary"
            disabled={!question.trim() || pending}
            aria-label="发送问题"
          >
            <ArrowUp size={16} />
          </button>
        </form>

        {ready && (
          <label className="check roomCloudCheck">
            <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
            将问题和相关原文发给云端模型
          </label>
        )}

        {/* 下方回答区 */}
        <div className="roomQaAnswer" aria-live="polite">
          {pending && <p className="roomMutedEmpty">正在查找本场与项目依据…</p>}
          {error && (
            <p role="alert" className="warn roomCompactWarn">
              {error.message}{' '}
              <button
                type="button"
                className="text"
                disabled={pending || (error.remote && !ready)}
                onClick={() => ask(error.q, error.remote)}
              >
                重试
              </button>
            </p>
          )}
          {answer ? (
            <div className="agentAnswer">
              <div className="agentBar">
                <b>{answer.tool}</b>
                <button type="button" className="text" onClick={() => setAnswer(null)}>
                  清除
                </button>
              </div>
              <small className="qaAsked">问：{answer.question}</small>
              <p className="pre">{answer.text}</p>
              {answer.sources?.map((s, n) => (
                <a
                  key={n}
                  className="crossSource"
                  target="_blank"
                  rel="noreferrer"
                  href={'#/meeting/' + encodeURIComponent(s.mid) + '/' + encodeURIComponent(s.item)}
                >
                  <BookOpen size={13} />
                  {s.meeting} · {s.title}
                </a>
              ))}
              {answer.refs?.map((id) => {
                const row = byId.get(id)
                return (
                  row && (
                    <div className="agentSource" key={id}>
                      <button type="button" onClick={() => locate([id])}>
                        <small>
                          <BookOpen /> {stamp(row.at)} {row.speaker}
                        </small>
                        {row.text.slice(0, 120)}
                        {row.text.length > 120 ? '…' : ''}
                      </button>
                    </div>
                  )
                )
              })}
            </div>
          ) : (
            !pending &&
            !error && (
              <p className="roomMutedEmpty">
                在上方输入问题或点快捷标签，AI 回答与原话依据会显示在这里。
              </p>
            )
          )}
        </div>
      </section>

      {/* 最下方：实时字幕（默认折叠） */}
      <section className={'roomCaptionDrawer' + (captionsExpanded ? ' open' : '')} aria-label="实时字幕">
        <div className="captionDrawerBar">
          <button
            type="button"
            className="captionDrawerToggle"
            aria-expanded={captionsExpanded}
            onClick={() => setCaptionsExpanded((v) => !v)}
          >
            {captionsExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <Captions size={15} />
            <b>实时字幕</b>
            <span className="captionCount">{rows.length} 条</span>
          </button>
          <button
            type="button"
            className={'captionPinBtn' + (captionsOn ? ' on' : '')}
            title={captionsOn ? '关闭屏幕中下方电影字幕' : '在屏幕中下方显示电影字幕'}
            onClick={onToggleCaptions}
          >
            {captionsOn ? '屏幕字幕开' : '屏幕字幕关'}
          </button>
        </div>

        {!manage && text.trim() && (
          <div className="roomNoteLeftover">
            <p className="hint">主持权限已变更，请复制保存尚未提交的笔记。</p>
            <textarea readOnly value={text} />
            <button type="button" onClick={() => setNote({ text: '' })}>
              清空本页笔记
            </button>
          </div>
        )}

        {captionsExpanded && (
          <div className="captionDrawerBody">
            {manage && (
              <div className="roomQuickNote">
                <input
                  value={text}
                  placeholder="补充主持人笔记（会同步到字幕与纪要）…"
                  maxLength={3000}
                  onChange={(e) => setNote({ text: e.target.value, requestId: crypto.randomUUID() })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && text.trim() && !busy) {
                      e.preventDefault()
                      run(async () => {
                        await api('meetings/' + m.id + '/note', { text, requestId })
                        setNote((cur) => (cur.requestId === requestId ? { text: '' } : cur))
                      })
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={busy || !text.trim()}
                  onClick={() =>
                    run(async () => {
                      await api('meetings/' + m.id + '/note', { text, requestId })
                      setNote((cur) => (cur.requestId === requestId ? { text: '' } : cur))
                    })
                  }
                >
                  添加
                </button>
              </div>
            )}

            <div className="captionList">
              {rows.length ? (
                <>
                  {rows
                    .slice(-limit)
                    .reverse()
                    .map((r) => (
                      <p
                        id={'line-' + r.id}
                        key={r.id}
                        className={highlightId === r.id ? 'captionLine active' : 'captionLine'}
                      >
                        <small>
                          {stamp(r.at)} {r.speaker}
                        </small>
                        <span>{r.text}</span>
                      </p>
                    ))}
                  {rows.length > limit && (
                    <button
                      type="button"
                      className="text"
                      onClick={() => setLimit((n) => n + 80)}
                    >
                      查看更早的字幕
                    </button>
                  )}
                </>
              ) : (
                <p className="roomMutedEmpty">
                  {m.record
                    ? '等待发言字幕或主持人添加笔记…'
                    : '暂无实时字幕记录，主持人可在此补充笔记。'}
                </p>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

function MembersPanel({ m, choose }) {
  const participants = useParticipants()
  const { run, setPanel, busy } = useApp()
  const manage = !!m.permissions?.manage
  const cmd = (op, uid) => run(() => api('meetings/' + m.id + '/moderate', { uid, op }))

  return (
    <div className="membersStack">
      <div className="membersTop">
        <b>在线成员 · {participants.length}</b>
        {m.permissions?.invite && (
          <button type="button" onClick={() => setPanel({ invite: true })}>
            <UserPlus size={15} />
            邀请
          </button>
        )}
      </div>
      <div className="membersList">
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
              <div className="memberStatic grow">
                <Avatar uid={p.identity} />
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
              </div>
            )}
            {manage &&
              !p.isLocal &&
              p.identity !== (m.chair || m.host) &&
              !p.identity.startsWith('rec-') && (
                <>
                  <button
                    type="button"
                    className="icon"
                    title="静音"
                    onClick={() => cmd('mute', p.identity)}
                  >
                    <MicOff size={15} />
                  </button>
                  <button
                    type="button"
                    title="移出会议"
                    className="icon"
                    onClick={() => confirm('确定移出该成员？') && cmd('remove', p.identity)}
                  >
                    <UserMinus size={15} />
                  </button>
                </>
              )}
          </div>
        ))}
      </div>
    </div>
  )
}

function Side({ m, sideTab, onSelectTab, onClose, note, setNote, choose, captionsOn, onToggleCaptions }) {
  const participants = useParticipants()
  if (!sideTab) return null

  return (
    <aside className="roomSide" aria-label={sideTab === 'ai' ? 'AI 纪要与字幕' : '参会成员'}>
      <div className="sideTabsHead">
        <div className="sideTabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={sideTab === 'ai'}
            className={sideTab === 'ai' ? 'on' : ''}
            onClick={() => onSelectTab('ai')}
          >
            <Sparkles size={14} />
            AI 纪要与字幕
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sideTab === 'members'}
            className={sideTab === 'members' ? 'on' : ''}
            onClick={() => onSelectTab('members')}
          >
            <Users size={14} />
            成员 · {participants.length}
          </button>
        </div>
        <button type="button" className="icon sideClose" title="收起侧栏" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="sideBody">
        {sideTab === 'ai' ? (
          <AiCaptionsPanel
            m={m}
            note={note}
            setNote={setNote}
            captionsOn={captionsOn}
            onToggleCaptions={onToggleCaptions}
          />
        ) : (
          <MembersPanel m={m} choose={choose} />
        )}
      </div>
    </aside>
  )
}

export default function Room({ room, m, leave }) {
  const { run, toast, user, busy } = useApp()
  const host = !!m.permissions?.manage
  const [note, setNote] = useState({ text: '' })
  const dirty = !!note.text.trim()
  const hasSide = !!m.permissions
  const [handoff, choose] = useState(null)
  const [sideTab, setSideTab] = useState(hasSide && innerWidth > 850 ? 'ai' : '')
  const [captionsOn, setCaptionsOn] = useState(false)
  useLeaveGuard(dirty)

  useEffect(() => {
    if (!host) choose(null)
  }, [host])

  const toggleSide = (tab) => setSideTab((cur) => (cur === tab ? '' : tab))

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
          <VideoConference
            rows={m.rows || []}
            captionsOn={captionsOn}
            onToggleCaptions={() => setCaptionsOn((v) => !v)}
            sideTab={sideTab}
            onSelectSide={toggleSide}
            hasSide={hasSide}
          />
        </div>
        {hasSide && (
          <Side
            m={m}
            sideTab={sideTab}
            onSelectTab={setSideTab}
            onClose={() => setSideTab('')}
            note={note}
            setNote={setNote}
            choose={choose}
            captionsOn={captionsOn}
            onToggleCaptions={() => setCaptionsOn((v) => !v)}
          />
        )}
        {host && handoff !== null && (
          <Handoff
            m={m}
            initial={handoff}
            close={() => choose(null)}
            leave={leave}
            end={end}
            dirty={dirty}
          />
        )}
      </LiveKitRoom>
    </div>
  )
}
