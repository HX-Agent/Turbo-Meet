import { References, Decision, Attendance } from './ReviewDetails'
import { SpeakerReview } from './SpeakerReview'
import { mergeDraftOntoLatest } from './draft-merge'
import DeviceCheck from './DeviceCheck'
import { IssuePanel } from './Issues'
import React, { useState, useRef, useEffect, useMemo } from 'react'
import MeetingAgent from './MeetingAgent'
import {
  ArrowLeft,
  Video,
  FileUp,
  Plus,
  UserPlus,
  Headphones,
  Download,
  BookOpen,
  ArrowUpRight,
  LoaderCircle,
  Send,
  Save,
  RefreshCw,
  MonitorPlay,
} from 'lucide-react'
import {
  useApp,
  useLeaveGuard,
  go,
  day,
  time,
  fmt,
  stamp,
  kinds,
  stateNames,
  Avatar,
  Badge,
  Empty,
  TaskRow,
  PeopleSelect,
  api,
} from './common'

function PendingFollowups({ m, host }) {
  const { users = [], run, busy, toast } = useApp()
  const records = m.pendingFollowups || []
  const [drafts, setDrafts] = useState({})
  if (!records.length) return null
  const patch = (id, value) => setDrafts((old) => ({ ...old, [id]: { ...old[id], ...value } }))
  const carry = (record) =>
    run(async () => {
      await api('meetings/' + m.id + '/followups/carry', { followup_id: record.id })
      toast('已带入本次会议')
    })
  const convert = (record) => {
    const draft = drafts[record.id] || {}
    if (!draft.owner || !draft.due) return toast('请补齐责任人和截止日期')
    run(async () => {
      await api('meetings/' + m.id + '/followups/' + encodeURIComponent(record.id) + '/convert', {
        owner: draft.owner,
        due: draft.due,
      })
      toast('已转为执行任务')
    })
  }
  return (
    <section className="card followupPanel">
      <h3>待确认遗留事项</h3>
      <p className="hint">这些事项不会自动创建任务或提醒。补齐责任人和日期后，才可由创建者转为任务。</p>
      {records.map((record) => {
        const draft = drafts[record.id] || {}
        return (
          <div className="followupCard" key={record.id}>
            <div className="row">
              <b>{record.title}</b>
              <span className="badge">{record.status === 'needs_review' ? '需复核来源' : '待确认'}</span>
            </div>
            {record.reason && <p>{record.reason}</p>}
            <small>
              来源会议：{record.sourceMeeting?.title || record.source?.mid}
              {record.evidence ? ' · 可回看原文' : ' · 原文不可用'}
            </small>
            <div className="inline">
              <a
                className="text"
                href={'#/meeting/' + encodeURIComponent(record.source.mid) + '/' + encodeURIComponent(record.source.item)}
              >
                查看来源
              </a>
              {host && !record.carried && (
                <button className="text" disabled={busy} onClick={() => carry(record)}>
                  带入本次会议
                </button>
              )}
              {host && record.carried && (
                <>
                  <select
                    aria-label="遗留事项负责人"
                    value={draft.owner || record.suggestedOwner || ''}
                    onChange={(e) => patch(record.id, { owner: e.target.value })}
                  >
                    <option value="">选择负责人</option>
                    {users.filter((item) => !item.disabled).map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="遗留事项截止日期"
                    type="date"
                    value={draft.due || ''}
                    onChange={(e) => patch(record.id, { due: e.target.value })}
                  />
                  <button disabled={busy} onClick={() => convert(record)}>
                    转为任务
                  </button>
                </>
              )}
            </div>
          </div>
        )
      })}
    </section>
  )
}

function Lobby({ m, host }) {
  const manage = m.status === 'live' ? m.permissions?.manage : host
  const { config, uid, user, tasks, meetings, setPanel, run, join, busy } = useApp()
  const [consent, setConsent] = useState(false)
  const [audioConsent, agreeAudio] = useState(false)
  const upcoming = tasks.filter(
    (t) => t.project_id === m.project_id && !['done', 'cancelled'].includes(t.status),
  )
  const unresolved = meetings
    .filter((x) => x.id !== m.id && x.project_id === m.project_id && x.status === 'published')
    .flatMap((x) => x.unresolved || [])
  const action = (op, data = {}) => run(() => api('meetings/' + m.id + '/' + op, data))
  return (
    <div className="columns">
      <div className="stack">
        <PendingFollowups m={m} host={host} />
        <section className="card">
          <h2>议程与项目背景</h2>
          <p className="pre">{m.agenda || '未设置议程'}</p>
          {m.context && Object.keys(m.context).length > 0 && <pre>{JSON.stringify(m.context, null, 2)}</pre>}
          <h3>上次未完事项</h3>
          {upcoming.map((t) => (
            <TaskRow key={t.id} t={t} />
          ))}
          {unresolved.map((s, i) => (
            <p className="hint" key={i}>
              {s}
            </p>
          ))}
          {!upcoming.length && !unresolved.length && <p>这个项目暂无未完成事项。</p>}
        </section>
        <section className="card">
          <div className="row">
            <h2>
              参会人 <small>{m.participants.length + 1} 人</small>
            </h2>
            {m.permissions?.invite && (
              <button onClick={() => setPanel({ invite: true })}>
                <UserPlus />
                邀请成员
              </button>
            )}
          </div>
          {[m.host, ...m.participants].map((id) => (
            <div className="line" key={id}>
              <Avatar uid={id} />
              <div className="grow">
                {user(id).name} <small>{user(id).department}</small>
              </div>
              <span className="muted">
                {m.unavailable?.includes(id)
                  ? '已移出'
                  : id === (m.chair || m.host)
                    ? '主持人'
                    : id === m.host
                      ? '参会人'
                      : m.rsvp[id] === 'pending'
                        ? '待回复'
                        : stateNames[m.rsvp[id]]}
              </span>
            </div>
          ))}
        </section>
      </div>
      <section className="card lobbyControls">
        <div className="glyph draft">
          <MonitorPlay />
        </div>
        <h2 className="space">会前准备</h2>
        <p>加入后默认关闭摄像头和麦克风，可在会议中随时开启。</p>
        <DeviceCheck />
        {!host && (
          <div className="inline">
            <button
              disabled={m.rsvp[uid] === 'accepted'}
              onClick={() => action('rsvp', { choice: 'accepted' })}
            >
              接受邀请
            </button>
            <button
              disabled={m.rsvp[uid] === 'declined'}
              onClick={() => action('rsvp', { choice: 'declined' })}
            >
              拒绝邀请
            </button>
          </div>
        )}
        <small>系统记录在线区间，会议创建者可查看内部成员时长。连接记录保留 {config.days} 天。</small>
        {(m.record || m.useAI) && (
          <label className="check hint">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            同意
            {m.record ? '本次会议录音、转写，发布后成员可查看，原始资料保留 ' + config.days + ' 天。' : ''}
            {m.liveAI
              ? '会中及会后向云端发送经代号处理的会议文字，用于整理及主持人问答。'
              : m.useAI
                ? m.aiLocal
                  ? '本机模型整理会议。'
                  : '会后将会议文字发给云端整理。'
                : ''}
          </label>
        )}
        {m.modelPlan?.audio && (
          <label className="check hint">
            <input type="checkbox" checked={audioConsent} onChange={(e) => agreeAudio(e.target.checked)} />
            同意将原始音频发送至 {m.modelPlan.audio.label}（{m.modelPlan.audio.model}）转写。
          </label>
        )}
        {m.recordError && <p className="warn">{m.recordError}</p>}
        <button
          className="primary full"
          disabled={
            busy ||
            (m.modelPlan?.audio && !audioConsent) ||
            (!host && m.status !== 'live') ||
            ((m.record || m.useAI) && !consent)
          }
          onClick={() => join(m, consent)}
        >
          <Video />
          {busy ? '连接中…' : m.status === 'live' ? '进入会议' : host ? '开始会议' : '等待主持人开始'}
        </button>
        {manage &&
          (m.status === 'scheduled' ? (
            <>
              <button className="full" onClick={() => setPanel({ import: true })}>
                <FileUp />
                导入已有记录
              </button>
              <button className="text full" onClick={() => confirm('确认取消本次会议？') && action('cancel')}>
                取消会议
              </button>
            </>
          ) : (
            <button
              className="danger full"
              onClick={() => confirm('结束所有人的会议并生成草稿？') && action('end')}
            >
              结束会议
            </button>
          ))}
      </section>
    </div>
  )
}
function saveText(file, body, type = 'text/plain') {
  const a = document.createElement('a')
  const url = URL.createObjectURL(
    new Blob(type === 'application/json' ? [body] : ['\ufeff', body], { type: type + ';charset=utf-8' }),
  )
  a.href = url
  a.download = file.replace(/[<>:"/\\|?*]/g, '_')
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function Evidence({ m, focus, setFocus }) {
  const { toast } = useApp()
  const speakers = useMemo(() => new Map(m.speakerView?.segments.map((s) => [s.segmentId, s])), [m.speakerView])
  const [q, setQ] = useState(''),
    [current, setCurrent] = useState(m.media[0]?.id),
    [page, setPage] = useState(0),
    [playing, setPlaying] = useState('')
  const audio = useRef(null),
    scroll = useRef(null)
  const matches = useMemo(() => {
    const selected = new Set(focus)
    const find = q.trim().toLowerCase()
    return m.rows.filter((row) =>
      selected.size
        ? selected.has(row.id)
        : !find || (row.speaker + ' ' + row.text).toLowerCase().includes(find),
    )
  }, [m.rows, focus, q])
  const total = Math.ceil(matches.length / 60)
  const index = Math.min(page, Math.max(total - 1, 0))
  useEffect(() => {
    setPage(0)
    if (focus.length) setQ('')
  }, [focus, q])
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [focus, index, q])
  const play = async (r) => {
    const player = audio.current,
      track = m.media.find((t) => t.id === r.track)
    if (!track || !player || !r.track) return
    setCurrent(track.id)
    setPlaying(r.id)
    const src = '/api/meetings/' + m.id + '/audio/' + track.id
    try {
      if (player.getAttribute('src') !== src) player.src = src
      player.currentTime = Math.max(0, (r.at ?? track.offset) - track.offset - 0.15)
      await player.play()
    } catch (e) {
      if (e.name !== 'AbortError') {
        setPlaying('')
        toast('无法播放录音，请检查网络和回放权限')
      }
    }
  }
  return (
    <section className="card evidence" id="evidence">
      <div className="row">
        <h2>
          转写原文 <small>{m.rows.length} 段</small>
        </h2>
        {!m.purged && !!m.rows.length && (
          <button
            className="text"
            onClick={() =>
              saveText(
                m.title + '-原文.txt',
                m.rows
                  .map((r) => '[' + stamp(r.at) + '] ' + (r.speaker || '会议记录') + '：' + r.text)
                  .join('\r\n'),
              )
            }
          >
            <Download />
            导出原文
          </button>
        )}
      </div>
      {current && !m.purged && (
        <>
          <select
            aria-label="回放音轨"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value)
              setPlaying('')
            }}
          >
            {m.media.map((t, i) => (
              <option key={t.id} value={t.id}>
                {i + 1} · {t.speaker}
              </option>
            ))}
          </select>
          <audio
            ref={audio}
            controls
            src={'/api/meetings/' + m.id + '/audio/' + current}
            preload="metadata"
            onEnded={() => setPlaying('')}
          />
        </>
      )}
      {m.purged ? (
        <p>原始资料已按保留期限清理。</p>
      ) : (
        <>
          <input
            type="search"
            aria-label="搜索发言人或关键词"
            placeholder="搜索发言人或关键词"
            value={q}
            onChange={(e) => {
              if (focus.length) setFocus([])
              setQ(e.target.value)
            }}
          />
          {(focus.length > 0 || q) && (
            <div className="row resultMeta">
              <small>
                {focus.length ? '引用' : '匹配'} {matches.length} 段
              </small>
              <button
                className="text"
                onClick={() => {
                  setFocus([])
                  setQ('')
                }}
              >
                显示所有原文
              </button>
            </div>
          )}
          <div className="scroll" ref={scroll}>
            {matches.slice(index * 60, index * 60 + 60).map((r) => {
              const Tag = r.track ? 'button' : 'div'
              const speaker = speakers.get(r.id)
              return (
                <Tag
                  key={r.id}
                  className={
                    'quote ' + (focus.includes(r.id) ? 'active ' : '') + (playing === r.id ? 'playing' : '')
                  }
                  onClick={r.track ? () => play(r) : undefined}
                >
                  <div className="row">
                    <b>{speaker?.resolvedSpeaker || r.speaker || '会议记录'}</b>
                    {speaker?.attributionSource === 'review' && <small>发言人核对 · 已核实</small>}
                    {speaker?.verificationStatus === 'conflict' && <small className="warn">发言归属冲突</small>}
                    <small>
                      {r.track && <Headphones size={13} />} {stamp(r.at)}
                    </small>
                  </div>
                  <p>{r.text}</p>
                </Tag>
              )
            })}
            {!matches.length && <Empty>{q ? '没有匹配的发言，试试其他关键词' : '暂无原文'}</Empty>}
          </div>
          {total > 1 && (
            <div className="row pager">
              <button disabled={index === 0} onClick={() => setPage(index - 1)}>
                上一页
              </button>
              <small>
                {index + 1} / {total}
              </small>
              <button disabled={index + 1 >= total} onClick={() => setPage(index + 1)}>
                下一页
              </button>
            </div>
          )}
          {m.expires && <small>原文与录音保留至 {day(m.expires)}</small>}
        </>
      )}
    </section>
  )
}
const structuredStatusNames = {
  resolved: '已解决',
  partial: '部分解决',
  pending: '待决',
  insufficient: '信息不足 · 待核实',
}
function StructuredSummary({ data, edit, patch, onEvidence }) {
  if (!data) return null
  const field = (section, index, key, value) => {
    const next = structuredSummaryClone(data)
    if (section === 'purpose') next.purpose[key] = value
    else next[section][index][key] = value
    patch(next)
  }
  const refs = (entry) =>
    entry.refs?.length ? (
      <button className="text" type="button" onClick={() => onEvidence(entry.refs)}>
        <BookOpen /> {entry.refs.length} 段原文
      </button>
    ) : (
      <small className="warn">无原文引用 · {entry.status === 'insufficient' ? '待核实' : '请补充证据'}</small>
    )
  const group = (title, section, entries) => (
    <div className="structuredGroup">
      <h4>{title}</h4>
      {!entries.length && <small>暂无记录</small>}
      {entries.map((entry, index) => (
        <div className="structuredEntry" key={entry.id}>
          {edit ? (
            <>
              <input
                value={entry.title}
                maxLength={500}
                aria-label={title + '内容'}
                onChange={(e) => field(section, index, 'title', e.target.value)}
              />
              <div className="fields">
                <select
                  aria-label={title + '状态'}
                  value={entry.status}
                  onChange={(e) => field(section, index, 'status', e.target.value)}
                >
                  {Object.entries(structuredStatusNames)
                    .filter(([key]) => section !== 'unresolved' || ['pending', 'insufficient'].includes(key))
                    .map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                </select>
                {section === 'problems' && (
                  <input
                    value={entry.handling}
                    maxLength={1000}
                    placeholder="处理方式"
                    onChange={(e) => field(section, index, 'handling', e.target.value)}
                  />
                )}
                {section === 'problems' && (
                  <input
                    value={entry.result}
                    maxLength={1000}
                    placeholder="处理结果"
                    onChange={(e) => field(section, index, 'result', e.target.value)}
                  />
                )}
                {section === 'results' && (
                  <input
                    value={entry.reason}
                    maxLength={1000}
                    placeholder="结果说明"
                    onChange={(e) => field(section, index, 'reason', e.target.value)}
                  />
                )}
                {section === 'unresolved' && (
                  <>
                    <input
                      value={entry.owner}
                      maxLength={120}
                      placeholder="负责人 ID"
                      aria-label="遗留事项负责人"
                      onChange={(e) => field(section, index, 'owner', e.target.value)}
                    />
                    <input
                      value={entry.due}
                      type="date"
                      aria-label="遗留事项截止日期"
                      onChange={(e) => field(section, index, 'due', e.target.value)}
                    />
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <b>{entry.title}</b>
              <small> · {structuredStatusNames[entry.status] || entry.status}</small>
              {entry.handling && <p>处理：{entry.handling}</p>}
              {entry.result && <p>结果：{entry.result}</p>}
              {entry.reason && <p>说明：{entry.reason}</p>}
            </>
          )}
          <div className="row sources">{refs(entry)}</div>
        </div>
      ))}
    </div>
  )
  return (
    <section className="structuredSummary card" aria-label="结构化会议摘要">
      <div className="row">
        <h3>结构化摘要</h3>
        <small>每个字段都应回到原文核对</small>
      </div>
      <div className="structuredGroup">
        <h4>会议目的</h4>
        {edit ? (
          <textarea
            rows={2}
            maxLength={2000}
            aria-label="会议目的"
            value={data.purpose.text}
            onChange={(e) => field('purpose', 0, 'text', e.target.value)}
          />
        ) : (
          <p className="pre">{data.purpose.text || '未提取到明确目的'}</p>
        )}
        <div className="row sources">{refs(data.purpose)}</div>
      </div>
      {group('主要问题', 'problems', data.problems)}
      {group('处理结果', 'results', data.results)}
      {group('遗留与行动候选', 'unresolved', data.unresolved)}
    </section>
  )
}
function structuredSummaryClone(data) {
  return JSON.parse(JSON.stringify(data))
}
function Draft({ m, host, latest, lock, dirty }) {
  const { user, users, uid, tasks, setPanel, run, busy, toast, config } = useApp()
  const [items, setItems] = useState(m.items),
    [summary, setSummary] = useState(m.summary),
    [structuredSummary, setStructuredSummary] = useState(
      m.structuredSummary || {
        version: 1,
        purpose: { id: 'purpose', text: m.summary || '', refs: [] },
        problems: [],
        results: [],
        unresolved: [],
        source: { revision: m.rev, generatedAt: 0, engine: '历史记录' },
      },
    ),
    [taskChanges, setTaskChanges] = useState(m.taskChangeSuggestions || []),
    [focus, setFocus] = useState([]),
    [confirming, setConfirming] = useState(false),
    [previewData, setPreviewData] = useState(null),
    [publishError, setPublishError] = useState(''),
    [rebasing, setRebasing] = useState(false)
  const publishKey = useRef(crypto.randomUUID())
  useEffect(() => {
    if (m.status !== 'published') return
    const part = location.hash.split('/')[3]
    if (!part) return
    let code
    try {
      code = decodeURIComponent(part)
    } catch {
      return
    }
    const target = m.items.find((i) => i.id === code)
    if (!target) return
    setFocus(target.refs)
    const el = document.getElementById('item-' + code)
    el?.scrollIntoView({ block: 'center' })
    el?.classList.add('linkedItem')
  }, [m.id, m.status])
  const edit = m.permissions?.review && m.status === 'review'
  const open = (m.taskOptions || tasks).filter(
    (t) => t.project_id === m.project_id && !['done', 'cancelled'].includes(t.status),
  )
  const reopenable = (m.reopenableTasks || []).filter(
    (t) => t.project_id === m.project_id && t.status === 'cancelled',
  )
  const changes = items.filter((i) => i.kind === 'task' && i.state === 'include')
  const restricted =
    !host && changes.some((i) => i.target && (i.owner !== uid || !open.some((t) => t.id === i.target)))
  const stale = dirty && (latest.status !== 'review' || m.rev !== latest.rev)
  const speakerByRow = useMemo(
    () => new Map((latest.speakerView?.segments || []).map((s) => [s.segmentId, s])),
    [latest.speakerView],
  )
  const evidenceByRow = useMemo(() => new Map(m.rows.map((row) => [row.id, row])), [m.rows])
  const targeted = new Set(changes.map((i) => i.target).filter(Boolean))
  const cancelable = open.filter((t) => !targeted.has(t.id))
  const deferredItems = items.filter(
    (i) => (i.kind === 'task' && i.state === 'hold') || (i.kind === 'question' && i.state === 'include'),
  )
  useEffect(() => {
    if (stale) document.querySelector('.conflictPanel')?.scrollIntoView({ block: 'nearest' })
  }, [stale])
  const incomplete = items.filter((i) => !i.title.trim() || i.title.length > 500 || i.reason?.length > 1000)
  const noSource = items.filter(
    (i) => i.state === 'include' && !i.refs.length && (!i.manual || i.kind === 'decision'),
  )
  const missing = changes.filter((i) => !i.due || !i.owner)
  const bad =
    noSource.length > 0 ||
    missing.length > 0 ||
    incomplete.length > 0 ||
    (!summary.trim() && !items.some((i) => i.state === 'include'))
  const mark = () => {
    lock(m)
    setConfirming(false)
    setPreviewData(null)
    setPublishError('')
    publishKey.current = crypto.randomUUID()
  }
  const jump = () => {
    const item = incomplete[0] || noSource[0] || missing[0]
    if (!item) return
    const row = document.getElementById('item-' + item?.id)
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    if (noSource.includes(item)) {
      row?.querySelector('.referencePicker summary')?.focus({ preventScroll: true })
      return
    }
    row
      ?.querySelector(
        !item.title.trim() || item.title.length > 500
          ? 'input'
          : item.reason?.length > 1000
            ? 'input.reason'
            : !item.owner
              ? 'select[aria-label=负责人]'
              : 'input[type=date]',
      )
      ?.focus({ preventScroll: true })
  }
  useLeaveGuard(dirty)
  const editGuard = busy || stale
  const canMerge = latest.status === 'review' && (host || !!latest.permissions?.review)
  const patch = (id, obj) => {
    mark()
    setItems((old) =>
      old.map((i) =>
        i.id === id
          ? {
              ...i,
              ...obj,
              ...(obj.owner ? { collaborators: i.collaborators.filter((u) => u !== obj.owner) } : {}),
            }
          : i,
      ),
    )
  }
  const add = (kind, refs = [], title = '') => {
    mark()
    const id = crypto.randomUUID()
    setItems([
      ...items,
      {
        id,
        kind,
        title,
        refs,
        reason: '',
        manual: !refs.length && kind !== 'decision',
        state: refs.length ? 'hold' : 'include',
        due: '',
        owner: '',
        target: '',
        collaborators: [],
      },
    ])
    requestAnimationFrame(() =>
      document
        .getElementById('item-' + id)
        ?.querySelector('input')
        ?.focus(),
    )
  }
  function merge(from, to) {
    mark()
    const target = items.find((t) => t.id === to)
    if (!target) return
    setItems(
      items
        .filter((i) => i.id !== from.id)
        .map((i) =>
          i.id === to
            ? { ...i, title: i.title + '；' + from.title, refs: [...new Set([...i.refs, ...from.refs])] }
            : i,
        ),
    )
  }
  async function openPublishPreview() {
    setPublishError('')
    await run(async () => {
      const data = await api('meetings/' + m.id + '/publish-preview', {
        items,
        taskChanges,
        summary,
        structuredSummary,
      })
      setPreviewData(data)
      setConfirming(true)
    })
  }
  async function submit(publish) {
    setPublishError('')
    try {
      await run(async () => {
        await api(
          'meetings/' + m.id + '/' + (publish ? 'publish' : 'draft'),
          {
            rev: m.rev,
            taskRoute: m.taskRoute,
            items,
            summary,
            structuredSummary,
            taskChanges,
          },
          publish ? { key: publishKey.current } : undefined,
        )
        lock(null)
        setConfirming(false)
        setPreviewData(null)
        publishKey.current = crypto.randomUUID()
        toast(publish ? '纪要已发布，任务已进入跟进列表' : '草稿已保存')
      })
    } catch (e) {
      if (publish) setPublishError(e?.message || '发布失败，草稿内容已保留，可修正后重试')
    }
  }
  const mergeBase = () =>
    m._mergeBase || {
      summary: m.summary || '',
      items: m.items || [],
      structuredSummary: m.structuredSummary,
      taskChanges: m.taskChangeSuggestions || [],
    }
  async function rebaseAndSave() {
    if (rebasing) return
    setPublishError('')
    const merged = mergeDraftOntoLatest(
      mergeBase(),
      { summary, items, structuredSummary, taskChanges },
      latest,
    )
    const mergedSnapshot = {
      ...latest,
      summary: merged.summary,
      items: merged.items,
      structuredSummary: merged.structuredSummary,
      taskChangeSuggestions: merged.taskChanges,
      rev: latest.rev,
      _rebased: true,
      _mergeBase: {
        summary: latest.summary || '',
        items: latest.items || [],
        structuredSummary: latest.structuredSummary,
        taskChanges: latest.taskChangeSuggestions || [],
      },
    }
    setRebasing(true)
    try {
      const result = await api('meetings/' + m.id + '/draft', {
        rev: latest.rev,
        taskRoute: latest.taskRoute ?? m.taskRoute,
        summary: merged.summary,
        items: merged.items,
        structuredSummary: merged.structuredSummary,
        taskChanges: merged.taskChanges,
      })
      lock(null)
      setConfirming(false)
      setPreviewData(null)
      publishKey.current = crypto.randomUUID()
      toast('已合并最新版并保存为第 ' + (result?.rev || latest.rev + 1) + ' 版')
    } catch (e) {
      lock(mergedSnapshot)
      toast('合并保存失败：' + (e?.message || '未知错误') + '，已保留合并结果，请核对后重试')
    } finally {
      setRebasing(false)
    }
    await run(async () => {})
  }
  function exportDraft() {
    const who = (id) => (id ? user(id).name : '未指定')
    const taskName = (id) =>
      [...(m.taskOptions || []), ...(m.reopenableTasks || []), ...(tasks || [])].find((t) => t.id === id)
        ?.title || id
    const lines = [
      '# ' + m.title + ' · 未保存修改（基于第 ' + m.rev + ' 版）',
      '',
      '## 摘要',
      summary || '（空）',
      '',
      '## 结构化摘要',
      '- 会议目的：' +
        (structuredSummary.purpose?.text || '（空）') +
        '（原文引用 ' +
        (structuredSummary.purpose?.refs?.length || 0) +
        ' 段）',
      '',
      '### 主要问题',
      ...(structuredSummary.problems || []).map(
        (p) =>
          '- ' +
          p.title +
          ' · ' +
          (structuredStatusNames[p.status] || p.status) +
          (p.handling ? ' · 处理：' + p.handling : '') +
          (p.result ? ' · 结果：' + p.result : ''),
      ),
      '',
      '### 处理结果',
      ...(structuredSummary.results || []).map(
        (r) =>
          '- ' +
          r.title +
          ' · ' +
          (structuredStatusNames[r.status] || r.status) +
          (r.reason ? ' · 说明：' + r.reason : ''),
      ),
      '',
      '### 遗留与行动候选',
      ...(structuredSummary.unresolved || []).map(
        (u) =>
          '- ' +
          u.title +
          ' · ' +
          (structuredStatusNames[u.status] || u.status) +
          (u.owner ? ' · ' + who(u.owner) : '') +
          (u.due ? ' · ' + u.due : ''),
      ),
      '',
      '## 条目',
      ...items.map(
        (i) =>
          '- [' +
          (kinds[i.kind] || i.kind) +
          '] ' +
          i.title +
          (i.owner ? ' · ' + who(i.owner) : '') +
          (i.due ? ' · ' + i.due : '') +
          ' · ' +
          (i.state === 'hold' ? '暂缓' : i.state === 'omit' ? '撤销' : '保留') +
          (i.reason ? '（' + i.reason + '）' : ''),
      ),
      '',
      '## 已分派任务变更建议',
      ...(taskChanges || []).map(
        (t) =>
          '- ' +
          (t.action === 'cancel' ? '建议取消' : '建议重新打开') +
          ' · ' +
          taskName(t.taskId) +
          ' · ' +
          (t.reason || '未填写原因'),
      ),
    ]
    saveText(m.title + '-本页修改.md', lines.join('\n'), 'text/markdown')
  }
  const attribution = (i) =>
    i.kind === 'viewpoint'
      ? '记录来源 · ' +
        ([
          ...new Set(
            m.rows
              .filter((r) => i.refs.includes(r.id))
              .map((r) => speakerByRow.get(r.id)?.resolvedSpeaker || r.speaker)
              .filter(Boolean),
          ),
        ].join('、') || '未知')
      : ''
  function download() {
    const doc = [
      '# ' + m.title,
      '',
      day(m.start) + ' · ' + m.project_id,
      '',
      summary,
      ...Object.entries(kinds).flatMap(([kind, title]) => [
        '',
        '## ' + title,
        ...items
          .filter((i) => i.kind === kind && i.state === 'include')
          .map(
            (i) =>
              '- ' +
              i.title +
              (i.kind === 'decision'
                ? i.confirmation
                  ? ' · 已签认 · ' + user(i.confirmation.by).name + ' · ' + fmt(i.confirmation.at)
                  : ' · 未签认，尚未生效'
                : '') +
              (i.kind === 'viewpoint' ? ' · ' + attribution(i) : '') +
              (i.manual ? ' · 人工补录' : m.purged ? ' · 原文已清理' : '') +
              (i.owner ? ' · ' + user(i.owner).name + ' · ' + i.due : '') +
              (i.reason ? '（' + i.reason + '）' : '') +
              ' ' +
              i.refs.map((id) => stamp(m.rows.find((r) => r.id === id)?.at)).join(' / '),
          ),
      ]),
    ]
    saveText(m.title + '.md', doc.join('\n'), 'text/markdown')
  }
  return (
    <div className="columns draftGrid">
      <div className="stack">
        <PendingFollowups m={m} host={host || !!m.permissions?.review} />
        {edit && !host && (
          <div className="hint">你和会议创建者都可以审核、发布纪要。任一方发布后，纪要即锁定。</div>
        )}
        {m.status === 'published' && <IssuePanel project={m.project_id} meeting={m} />}
        {(host || edit) && !m.purged && !stale && (
          <MeetingAgent
            m={m}
            onEvidence={(refs) => {
              setFocus(refs)
              document.getElementById('evidence')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
            }}
            onPropose={edit && !busy ? (refs, title) => add('task', refs, title) : null}
          />
        )}
        <section className="card">
          {stale && (
            <div className="conflictPanel" role="alert">
              <b>服务器已有更新（第 {latest.rev} 版）</b>
              <p>
                你正在编辑的是第 {m.rev} 版。可以把本页改过的字段合并到最新版，再保存为一个新版本；合并保存前不会改动服务器上的内容。
              </p>
              {!canMerge && <p className="warn">会议已发布或状态已变化，无法合并保存，请加载最新版后核对。</p>}
              <div className="inline">
                <button className="primary" disabled={busy || rebasing || !canMerge} onClick={rebaseAndSave}>
                  {rebasing ? '正在合并保存…' : '保留我的修改并合并保存为新版本'}
                </button>
                <button
                  disabled={busy || rebasing}
                  onClick={() => {
                    if (confirm('放弃本页修改并显示服务器版本，继续？')) lock(null)
                  }}
                >
                  放弃本页修改并加载最新版
                </button>
                <button className="text" disabled={busy || rebasing} onClick={exportDraft}>
                  导出本页修改（可读文本）
                </button>
              </div>
            </div>
          )}
          {!stale && m._rebased && (
            <p className="hint" role="status">
              已把你的修改合并到第 {m.rev} 版，请核对后点击下方“保存草稿”或“审核发布”。
            </p>
          )}
          <div className="row">
            <h2>{edit ? '审核纪要' : '会议纪要'}</h2>
            {!edit ? (
              <button onClick={download}>
                <Download />
                导出纪要
              </button>
            ) : (
              <small>
                {m.engine} · 第 {m.rev} 版
              </small>
            )}
          </div>
          <StructuredSummary
            data={structuredSummary}
            edit={edit}
            patch={(next) => {
              mark()
              setStructuredSummary(next)
            }}
            onEvidence={(refs) => {
              setFocus(refs)
              document.getElementById('evidence')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
            }}
          />
          <fieldset className="draftFields" disabled={editGuard && edit}>
            {edit ? (
              <>
                <p>发布前核对原文、负责人和日期。暂缓或撤销的条目仅创建者可见，摘要请同步核对。</p>
                <textarea
                  rows={4}
                  value={summary}
                  maxLength={6000}
                  aria-label="会议摘要"
                  placeholder="补充会议摘要"
                  onChange={(e) => {
                    mark()
                    setSummary(e.target.value)
                  }}
                />
              </>
            ) : (
              <p className="pre">{summary}</p>
            )}
            {edit && (
              <div className="row addReviewItem">
                <small>决策另行签认，发布纪要不代表批准。</small>
                <select
                  aria-label="添加纪要条目"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) add(e.target.value)
                  }}
                >
                  <option value="">＋ 添加条目</option>
                  {Object.entries(kinds).map(([kind, title]) => (
                    <option key={kind} value={kind}>
                      {title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {edit && (cancelable.length > 0 || reopenable.length > 0) && (
              <div className="taskChangeSuggestions">
                <h4>已分派任务变更建议</h4>
                <p className="hint">新版纪要没有继续列出这些任务时，默认继续执行。勾选后提交取消或重开建议，由原分派人确认。</p>
                {cancelable.map((t) => {
                  const current = taskChanges.find((x) => x.taskId === t.id && x.action === 'cancel')
                  return (
                    <div className="taskSuggestionRow" key={t.id}>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={!!current}
                          onChange={(e) => {
                            mark()
                            setTaskChanges((old) =>
                              e.target.checked
                                ? [...old, { taskId: t.id, action: 'cancel', reason: '本次纪要建议取消' }]
                                : old.filter((x) => x.taskId !== t.id),
                            )
                          }}
                        />
                        建议取消「{t.title}」 · {user(t.owner).name} · {t.due}
                      </label>
                      {current && (
                        <input
                          maxLength={600}
                          aria-label={'取消原因 · ' + t.title}
                          value={current.reason}
                          placeholder="填写建议取消原因"
                          onChange={(e) => {
                            mark()
                            setTaskChanges((old) =>
                              old.map((x) => (x.taskId === t.id ? { ...x, reason: e.target.value } : x)),
                            )
                          }}
                        />
                      )}
                    </div>
                  )
                })}
                {reopenable.map((t) => {
                  const current = taskChanges.find((x) => x.taskId === t.id && x.action === 'reopen')
                  return (
                    <div className="taskSuggestionRow" key={t.id}>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={!!current}
                          onChange={(e) => {
                            mark()
                            setTaskChanges((old) =>
                              e.target.checked
                                ? [...old, { taskId: t.id, action: 'reopen', reason: '本次纪要建议重新打开' }]
                                : old.filter((x) => x.taskId !== t.id),
                            )
                          }}
                        />
                        建议重新打开（已取消）「{t.title}」 · {user(t.owner).name} · {t.due}
                      </label>
                      {current && (
                        <input
                          maxLength={600}
                          aria-label={'重开原因 · ' + t.title}
                          value={current.reason}
                          placeholder="填写建议重新打开原因"
                          onChange={(e) => {
                            mark()
                            setTaskChanges((old) =>
                              old.map((x) => (x.taskId === t.id ? { ...x, reason: e.target.value } : x)),
                            )
                          }}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {Object.entries(kinds).map(([kind, title]) => {
              const group = items.filter((i) => i.kind === kind)
              if (!group.length) return null
              return (
                <div className="group" key={kind}>
                  <div className="row">
                    <h3>
                      {title} <small>{group.length}</small>
                    </h3>
                    {edit && (
                      <button className="text" onClick={() => add(kind)}>
                        <Plus />
                        添加
                      </button>
                    )}
                  </div>
                  {group.map((i, index) => {
                    const people = users.filter((u) => !u.disabled && u.id !== i.owner)
                    const conflict = open.some(
                      (t) => t.owner === i.owner && t.due === i.due && t.id !== i.target,
                    )
                    const other = group.filter((t) => t.id !== i.id)
                    const evidence = i.refs.map((id) => speakerByRow.get(id)).filter(Boolean)
                    const disputed = evidence.some((s) => s.verificationStatus === 'conflict')
                    const shared = latest.speakerReview?.sharedTrackIds || []
                    const unresolvedShared = evidence.some((s) => {
                      const track = evidenceByRow.get(s.segmentId)?.track
                      return s.verificationStatus !== 'verified' && (track ? shared.includes(track) : shared.length > 0)
                    })
                    const liveTask = tasks.find((t) => t.id === (i.task_id || i.target))
                    const task =
                      liveTask ||
                      tasks.find((t) => t.id === i.task_id) ||
                      (m.taskOptions || []).find((t) => t.id === (i.target || i.task_id))
                    const bind = (k) => ({
                      value: i[k] || '',
                      onChange: (e) => patch(i.id, { [k]: e.target.value }),
                    })
                    return (
                      <div id={'item-' + i.id} className={'item ' + i.state} key={i.id}>
                        {edit ? (
                          <>
                            <div className="row editrow">
                              <input
                                maxLength={500}
                                aria-label={title + '内容'}
                                placeholder="填写内容"
                                {...bind('title')}
                              />
                              <select aria-label="处理方式" {...bind('state')}>
                                <option value="include">保留</option>
                                <option value="hold">暂缓</option>
                                <option value="omit">撤销</option>
                              </select>
                            </div>
                            <input
                              className="reason"
                              maxLength={1000}
                              placeholder={kind === 'decision' ? '补充决定理由' : '补充背景或调整原因'}
                              {...bind('reason')}
                            />
                            {kind === 'task' && (
                              <>
                                <div className="fields">
                                  <select
                                    aria-label="负责人"
                                    value={i.owner || ''}
                                    onChange={(e) => patch(i.id, { owner: e.target.value, ownerConfirmed: !!e.target.value })}
                                  >
                                    <option value="">待指定负责人</option>
                                    {users
                                      .filter((u) => !u.disabled || u.id === i.owner)
                                      .map((u) => (
                                        <option key={u.id} value={u.id}>
                                          {u.name} · {u.department} ({u.id})
                                        </option>
                                      ))}
                                  </select>
                                  <input aria-label="截止日期" type="date" {...bind('due')} />
                                </div>
                                {unresolvedShared && !!i.owner && !i.ownerConfirmed && (
                                  <button type="button" className="text" onClick={() => patch(i.id, { ownerConfirmed: true })}>
                                    确认目录负责人 · {user(i.owner).name} ({i.owner})
                                  </button>
                                )}
                                {open.length > 0 && (
                                  <select aria-label="新建或更新" {...bind('target')}>
                                    <option value="">新建任务</option>
                                    {open.map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {i.candidates?.includes(t.id) ? '建议匹配 · ' : ''}更新 · {t.title} (
                                        {t.due})
                                      </option>
                                    ))}
                                  </select>
                                )}
                                {i.candidates?.length > 0 && !i.target && (
                                  <p className="warn">发现相似事项，请核对是否更新原单。</p>
                                )}
                                {(!i.due || !i.owner) && i.state === 'include' && (
                                  <p className="warn">负责人或日期待确认，可暂缓此项。</p>
                                )}
                                {conflict && <p className="warn">该负责人同日另有未完成任务。</p>}
                                {task &&
                                  (task.title !== i.title ||
                                    task.owner !== i.owner ||
                                    task.due !== i.due ||
                                    JSON.stringify(task.collaborators || []) !==
                                      JSON.stringify(i.collaborators || [])) && (
                                    <p className="hint">该任务发布后会生成更正建议，原分派人确认前保持原值。</p>
                                  )}
                                <details>
                                  <summary>协作人 · {i.collaborators.length} 位</summary>
                                  <PeopleSelect
                                    value={i.collaborators}
                                    onChange={(collaborators) => patch(i.id, { collaborators })}
                                    exclude={[i.owner]}
                                  />
                                </details>
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <b>
                              {index + 1}. {kind === 'task' && task ? task.title : i.title}
                            </b>
                            {i.reason && <p>{i.reason}</p>}
                            {i.taskChange?.status === 'pending' && (
                              <p className="hint">任务更正待原分派人确认，当前仍按原任务值执行。</p>
                            )}
                            {i.taskChange?.status === 'rejected' && (
                              <p className="hint">该条任务更正已被驳回，当前仍按原任务值执行。</p>
                            )}
                            {i.taskChange?.status === 'applied' && (
                              <p className="hint">任务更正已批准生效。</p>
                            )}
                            {(task?.owner || i.owner) && (
                              <p>
                                {user(task ? task.owner : i.owner).name} ·{' '}
                                {task ? task.due : i.due}{' '}
                                {task && (
                                  <button className="text" onClick={() => setPanel({ task: task.id })}>
                                    {stateNames[task.status]} · v{task.revision || task.history?.length || 1}{' '}
                                    <ArrowUpRight />
                                  </button>
                                )}
                              </p>
                            )}
                          </>
                        )}
                        {kind === 'decision' && <Decision item={i} m={m} />}
                        {kind === 'viewpoint' && <small>{attribution(i)}</small>}
                        {evidence.some((s) => s.attributionSource === 'review') && (
                          <small>发言人核对 · {[...new Set(evidence.filter((s) => s.resolvedSpeaker).map((s) => s.resolvedSpeaker))].join('、')}</small>
                        )}
                        {disputed && (
                          <p className="warn">
                            原文发言归属冲突。{edit && kind === 'task' && '请先核对发言人，或暂缓此项。'}
                          </p>
                        )}
                        {!disputed && unresolvedShared && <small>共麦原文 · 发言人待核实</small>}
                        {edit && noSource.includes(i) && <p className="warn">请关联原文，或先暂缓此条。</p>}
                        {edit && <References item={i} rows={m.rows} patch={patch} />}
                        <div className="row sources">
                          {i.refs.length ? (
                            <button
                              className="text"
                              onClick={() => {
                                setFocus(i.refs)
                                document
                                  .getElementById('evidence')
                                  ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                              }}
                            >
                              <BookOpen />
                              {i.refs.length} 段原文 · {stamp(m.rows.find((r) => r.id === i.refs[0])?.at)}
                            </button>
                          ) : (
                            <small>
                              {i.manual
                                ? '人工补录 · ' + user(i.enteredBy || uid).name
                                : m.purged
                                  ? (i.expiredEvidenceCount ? i.expiredEvidenceCount + ' 段' : '') +
                                    '原文已清理'
                                  : '无原文引用'}
                            </small>
                          )}
                          {edit && (
                            <div className="inline">
                              {other.length > 0 && (
                                <select
                                  aria-label="合并条目"
                                  value=""
                                  onChange={(e) => merge(i, e.target.value)}
                                >
                                  <option value="">合并到…</option>
                                  {other.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.title.slice(0, 16)}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <button
                                className="text"
                                onClick={() => {
                                  mark()
                                  setItems(items.filter((t) => t.id !== i.id))
                                }}
                              >
                                移除
                              </button>
                            </div>
                          )}
                        </div>
                        {!edit && i.resolution && <p>已关闭 · {i.resolution.reason}</p>}
                        {!edit && host && (i.kind === 'question' || i.state === 'hold') && (
                          <button
                            className="text"
                            onClick={() => {
                              const reason = prompt(
                                i.resolution
                                  ? '为什么要重新跟踪？'
                                  : '请填写处理结论。该项将从下次复盘中移除。',
                              )
                              if (reason)
                                run(() =>
                                  api('meetings/' + m.id + '/resolve', {
                                    item_id: i.id,
                                    reason,
                                    rev: m.rev,
                                    reopen: !!i.resolution,
                                  }),
                                )
                            }}
                          >
                            {i.resolution ? '重新跟踪' : '记录后续结论'}
                          </button>
                        )}
                        {!edit && host && i.state !== 'include' && (
                          <small>{i.state === 'hold' ? '已暂缓' : '已撤销'} · 仅你可见</small>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </fieldset>
          {edit && !stale && (
            <>
              <footer className="actions">
                {confirming && (
                  <div className="hint publishPreview" role="alert">
                    <b>发布预览</b>
                    <p>
                      确认向 {m.participants.length} 位内部参会人发布纪要与原文：新建{' '}
                      {previewData ? previewData.create.length : changes.filter((t) => !t.target).length}{' '}
                      条任务，提交{' '}
                      {previewData
                        ? previewData.proposals.length
                        : changes.filter((t) => t.target).length + taskChanges.length}{' '}
                      条变更审批建议，{previewData ? previewData.deferred.length : deferredItems.length}{' '}
                      条待确认/暂缓项不进入执行任务列表。
                      {config.hook && '已启用外部事件通知。'}
                      {changes.some((i) => !i.target) &&
                        (m.taskRoute ? '新任务将发送至「' + m.taskRoute.label + '」。' : '新任务保存在本地。')}
                      {changes.some((i) => i.target) && '更新的任务沿用原去向。'}发布后本版锁定。
                    </p>
                    {previewData?.create?.length > 0 && (
                      <div className="previewGroup">
                        <strong>将新建执行任务</strong>
                        {previewData.create.map((c) => (
                          <div className="previewRow" key={c.itemId}>
                            <span>
                              {c.title} · {c.owner ? user(c.owner).name : '待指定'} · {c.due || '未设日期'}
                            </span>
                            {c.evidence?.[0] && (
                              <small>
                                证据 [{stamp(c.evidence[0].at)}] {c.evidence[0].text}
                              </small>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {previewData?.proposals?.length > 0 && (
                      <div className="previewGroup">
                        <strong>将提交审批的更正/取消/重开建议（批准前原值生效）</strong>
                        {previewData.proposals.map((p, idx) => (
                          <div className="previewRow" key={p.taskId + '-' + idx}>
                            <span>
                              {p.action === 'cancel' ? '建议取消' : p.action === 'reopen' ? '建议重开' : '建议更正'} ·{' '}
                              {p.before.title}（{user(p.before.owner).name} · {p.before.due} →{' '}
                              {user(p.after.owner).name} · {p.after.due} / {stateNames[p.after.status] || p.after.status}
                              ） · 审批人：{user(p.approver).name}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {previewData?.deferred?.length > 0 && (
                      <div className="previewGroup">
                        <strong>待确认/暂缓项（不会进入执行任务）</strong>
                        {previewData.deferred.map((d) => (
                          <div className="previewRow" key={d.itemId}>
                            <span>
                              {d.title} · <small>{d.reason}</small>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {publishError && (
                  <p className="warn" role="alert">
                    {publishError}（草稿已保留，可直接重试）
                  </p>
                )}
                <div className="reviewState" role="status">
                  <b>{dirty ? '有未保存修改' : '已保存'}</b>
                  {incomplete.length || noSource.length || missing.length ? (
                    <button className="text" onClick={jump}>
                      {incomplete.length
                        ? '检查 ' + incomplete.length + ' 条内容'
                        : noSource.length
                          ? noSource.length + ' 条待关联原文'
                          : missing.length + ' 项待补负责人或日期'}
                    </button>
                  ) : (
                    <small>{bad ? '请补充摘要或条目' : changes.length + ' 项任务待发布'}</small>
                  )}
                </div>
                <button onClick={() => submit(false)} disabled={busy || !!incomplete.length}>
                  <Save />
                  保存草稿
                </button>
                <button
                  className="primary"
                  disabled={busy || bad}
                  onClick={() => (confirming ? submit(true) : openPublishPreview())}
                >
                  <Send />
                  {confirming ? '确认发布并下发' : '审核发布'}
                </button>
              </footer>
              {host && !m.purged && (
                <button
                  className="text"
                  onClick={() =>
                    confirm('重新生成会替换当前草稿，未保存的修改将丢失。继续？') &&
                    run(() =>
                      api('meetings/' + m.id + '/retry', {
                        rev: m.rev,
                        useAI:
                          (config.localAI || (m.useAI && !m.aiLocal)) &&
                          confirm(
                            !(m.useAI && !m.aiLocal)
                              ? '使用本机 Qwen2.5 重新整理？取消将仅使用本地规则。'
                              : '是否授权将经代号处理的会议原文提交给云端模型？取消将使用本地规则。',
                          ),
                      }).then(() => lock(null)),
                    )
                  }
                >
                  <RefreshCw />
                  重新生成
                </button>
              )}
            </>
          )}
        </section>
        {host && (
          <section className="card">
            {m.jobs?.map((j) => (
              <p key={j.id}>
                {j.type === 'webhook' ? '事件通知' : '工单同步'} · {j.error || '处理中'}{' '}
                {j.state === 'failed' && (
                  <button onClick={() => run(() => api('meetings/' + m.id + '/retry-job', { id: j.id }))}>
                    重试
                  </button>
                )}
              </p>
            ))}
            <details>
              <summary>版本与操作记录</summary>
              {m.versions?.map((v) => (
                <details key={v.id}>
                  <summary>
                    第 {v.rev} 版 · {fmt(v.time)}
                  </summary>
                  <p>{v.summary}</p>
                  {v.items.map((i) => (
                    <p key={i.id}>
                      {i.title} {i.owner && user(i.owner).name} {i.due}
                    </p>
                  ))}
                </details>
              ))}
              {m.audit?.map((a) => (
                <p key={a.id}>
                  {fmt(a.time)} · {user(a.by).name} · {a.action} {a.details}
                </p>
              ))}
            </details>
          </section>
        )}
      </div>
      <Evidence m={{ ...m, speakerView: latest.speakerView }} focus={focus} setFocus={setFocus} />
    </div>
  )
}
export function Meeting({ m, from }) {
  const { uid, run, user, config } = useApp()
  const [snapshot, lock] = useState(null)
  useEffect(() => {
    if (m && m.host !== uid && !m.permissions?.review) lock(null)
  }, [m?.permissions?.review, uid, m?.host])
  if (!m) return <Empty>正在加载会议…</Empty>
  const host = m.host === uid
  const local = host || m.permissions?.review ? snapshot : null
  let monthlyRoute
  try {
    const route = decodeURIComponent(from || '')
    if (/^(meetings|project|search)\/[^/]*\/monthly(-reports)?$/.test(route)) monthlyRoute = route
  } catch {}
  return (
    <>
      <div className="inline">
        <button
          className="icon"
          aria-label={monthlyRoute ? '返回月度统计' : '会议列表'}
          title={monthlyRoute ? '返回月度统计' : '会议列表'}
          onClick={() => go(monthlyRoute || 'meetings')}
        >
          <ArrowLeft />
        </button>
        <h1>{m.title}</h1>
        <Badge value={m.status} />
      </div>
      <p className="subtitle">
        {m.project_id}　/　{day(m.start)} {time(m.start)}　/　{m.duration} 分钟 {m.example && '　·　示例会议'}
        {m.chair && m.chair !== m.host && (
          <>
            　/　创建者 {user(m.host).name}　/　主持人 {user(m.chair).name}
          </>
        )}
      </p>
      {host && !m.example && !m.purged && ['published', 'review', 'failed'].includes(m.status) && (
        <Attendance meeting={m} />
      )}
      {['scheduled', 'live'].includes(m.status) ? (
        <Lobby key={m.id} m={m} host={host} />
      ) : m.status === 'published' || m.permissions?.review || (host && local) ? (
        <>
          {m.speakerReview && m.permissions?.review && !m.purged && <SpeakerReview key={m.id} m={m} />}
          <Draft
            key={m.id + ':' + (local || m).rev}
            m={local || m}
            latest={m}
            lock={lock}
            dirty={!!local}
            host={host}
          />
        </>
      ) : (
        <section className="card center">
          {m.status === 'processing' ? (
            <>
              <LoaderCircle className="spin" />
              <h2>正在整理会议</h2>
              <p>可以离开此页面，处理完成后会通知创建者和最终主持人。</p>
            </>
          ) : m.status === 'failed' && host ? (
            <>
              <p className="warn">{m.error}</p>
              {(m.useAI || m.modelPlan?.audio) && (
                <button
                  onClick={() =>
                    run(() =>
                      api('meetings/' + m.id + '/retry', {
                        rev: m.rev,
                        useAI: m.useAI,
                        audioConsent: m.modelPlan?.audio?.ref,
                      }),
                    )
                  }
                >
                  {m.needsCloudAudio ? '按原模型重试并允许发送剩余音频' : '按原模型重试'}
                </button>
              )}
              <button
                disabled={!!m.needsCloudAudio && !config.asr}
                onClick={() =>
                  run(() =>
                    api('meetings/' + m.id + '/retry', { rev: m.rev, useAI: false, localAudio: true }),
                  )
                }
              >
                {m.needsCloudAudio
                  ? config.asr
                    ? '仅在本地补转写并用规则整理'
                    : '本地转写模型未安装'
                  : '使用本地规则重试'}
              </button>
            </>
          ) : (
            <p>{m.status === 'cancelled' ? '会议已取消' : '请等待创建者或最终主持人发布纪要'}</p>
          )}
        </section>
      )}
    </>
  )
}
