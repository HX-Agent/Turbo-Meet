import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Headphones, Plus, RefreshCw, Save, ShieldCheck } from 'lucide-react'
import { api, fmt, kinds, stamp, useApp, useLeaveGuard } from './common'

const filters = [
  ['all', '全部'],
  ['unknown', '未知'],
  ['conflict', '冲突'],
  ['low', '低置信度'],
  ['unverified', '待核实'],
]
const statusNames = { unverified: '待核实', verified: '已核实', unknown: '未知', conflict: '冲突' }
const confidenceNames = { high: '高', medium: '中', low: '低', unknown: '未知' }
const emptyChanges = () => ({ sharedTrackIds: undefined, roles: {}, segments: {}, batchConfirm: undefined })

function initialDraft(m) {
  const review = m.speakerReview || {}
  const segments = {}
  for (const row of m.rows || []) {
    const seg = review.segments?.[row.id]
    segments[row.id] = {
      segmentId: row.id,
      originalSpeaker: row.speaker || '',
      roleId: seg?.roleId ?? null,
      mappedUid: seg?.mappedUid ?? null,
      confidence: seg?.confidence ?? 'unknown',
      status: seg?.status ?? 'unverified',
      verifiedBy: seg?.verifiedBy,
      verifiedAt: seg?.verifiedAt,
    }
  }
  return {
    sharedTrackIds: [...(review.sharedTrackIds || [])],
    roles: (review.roles || []).map((r) => ({ ...r, candidateUids: [...(r.candidateUids || [])] })),
    segments,
  }
}

function nextRoleId(roles) {
  const used = new Set(roles.map((r) => r.roleId))
  for (let i = 0; i < 26; i++) {
    const candidate = 'role-' + String.fromCharCode(65 + i)
    if (!used.has(candidate)) return candidate
  }
  return 'role-' + (roles.length + 1)
}

function buildPatch(rev, changes) {
  const body = { rev }
  if (changes.sharedTrackIds !== undefined) body.sharedTrackIds = changes.sharedTrackIds
  if (Object.keys(changes.roles).length)
    body.roles = Object.entries(changes.roles).map(([roleId, rest]) => ({ roleId, ...rest }))
  if (Object.keys(changes.segments).length) body.segments = changes.segments
  if (changes.batchConfirm?.targetIds?.length) body.batchConfirm = changes.batchConfirm
  return body
}

export function SpeakerReview({ m }) {
  const { user, users, run, toast, busy } = useApp()
  const [draft, setDraft] = useState(() => initialDraft(m))
  const [changes, setChanges] = useState(emptyChanges)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [preview, setPreview] = useState(null)
  const [selected, setSelected] = useState([])
  const [batchUid, setBatchUid] = useState('')
  const [playing, setPlaying] = useState('')
  const audio = useRef(null)
  const baseRev = useRef(m.rev)
  const staff = useMemo(() => (users || []).filter((u) => !u.disabled), [users])
  useLeaveGuard(dirty)

  useEffect(() => {
    if (!dirty && m.rev > baseRev.current) {
      baseRev.current = m.rev
      setDraft(initialDraft(m))
      setChanges(emptyChanges())
      setPreview(null)
      setSelected([])
      setError('')
    }
  }, [m, dirty])

  const viewSegments = useMemo(() => {
    return (m.rows || []).map((row) => {
      const seg = draft.segments[row.id] || {}
      return {
        row,
        seg,
        status: seg.status || 'unverified',
        confidence: seg.confidence || 'unknown',
        mappedUid: seg.mappedUid ?? null,
        verifiedBy: seg.verifiedBy,
        verifiedAt: seg.verifiedAt,
      }
    })
  }, [m.rows, draft.segments])

  const shown = useMemo(
    () =>
      viewSegments.filter(
        (x) => filter === 'all' || (filter === 'low' ? x.confidence === 'low' : x.status === filter),
      ),
    [viewSegments, filter],
  )

  const toggleTrack = (trackId) => {
    const next = draft.sharedTrackIds.includes(trackId)
      ? draft.sharedTrackIds.filter((id) => id !== trackId)
      : [...draft.sharedTrackIds, trackId]
    setDraft((d) => ({ ...d, sharedTrackIds: next }))
    setChanges((c) => ({ ...c, sharedTrackIds: next }))
    setDirty(true)
  }

  const addRole = () => {
    const roleId = nextRoleId(draft.roles)
    const role = {
      roleId,
      label: '本场角色 ' + roleId.slice(5),
      candidateUids: [],
      mappedUid: null,
      confidence: 'unknown',
      status: 'unverified',
    }
    setDraft((d) => ({ ...d, roles: [...d.roles, role] }))
    setChanges((c) => ({
      ...c,
      roles: {
        ...c.roles,
        [roleId]: { label: role.label, mappedUid: null, status: 'unverified', confidence: 'unknown' },
      },
    }))
    setDirty(true)
  }

  const setRole = (roleId, obj) => {
    setDraft((d) => ({ ...d, roles: d.roles.map((r) => (r.roleId === roleId ? { ...r, ...obj } : r)) }))
    setChanges((c) => ({ ...c, roles: { ...c.roles, [roleId]: { ...(c.roles[roleId] || {}), ...obj } } }))
    setDirty(true)
  }

  const setSegment = (segmentId, obj, patchFields = obj, replace = false) => {
    setDraft((d) => ({
      ...d,
      segments: { ...d.segments, [segmentId]: { ...(d.segments[segmentId] || {}), ...obj } },
    }))
    setChanges((c) => ({
      ...c,
      segments: { ...c.segments, [segmentId]: { ...(replace ? {} : c.segments[segmentId]), ...patchFields } },
    }))
    setDirty(true)
  }

  const toggleSelect = (segmentId) =>
    setSelected((old) =>
      old.includes(segmentId) ? old.filter((id) => id !== segmentId) : [...old, segmentId],
    )

  const queueBatch = () => {
    if (!selected.length) return
    const mappedUid = batchUid || null
    const status = mappedUid ? 'verified' : 'unknown'
    setChanges((c) => ({
      ...c,
      batchConfirm: { targetIds: [...selected], mappedUid, status },
    }))
    setDirty(true)
  }

  const showPreview = async () => {
    setError('')
    try {
      setPreview(
        await api('meetings/' + m.id + '/speaker-review/preview', buildPatch(baseRev.current, changes)),
      )
    } catch (e) {
      setError(e.message || '无法生成影响预览')
    }
  }

  const save = async () => {
    setError('')
    await run(async () => {
      try {
        const saved = await api('meetings/' + m.id + '/speaker-review', buildPatch(baseRev.current, changes))
        baseRev.current = saved.rev
        setDraft(initialDraft({ ...m, speakerReview: saved.review }))
        setDirty(false)
        setChanges(emptyChanges())
        setPreview(null)
        setSelected([])
        toast('共麦发言人核对已保存')
      } catch (e) {
        // Keep the unsaved form draft and all inputs when the server rejects the patch.
        setError(e.message || '保存失败，当前未保存修改已保留，请重试')
      }
    })
  }

  const trackFor = (row) =>
    (m.media || []).find((t) => t.id === row.track) ||
    (!row.track && m.media?.length === 1 && draft.sharedTrackIds.includes(m.media[0].id) ? m.media[0] : null)
  const play = async (row) => {
    const track = trackFor(row)
    if (!track || !audio.current) return
    const src = '/api/meetings/' + m.id + '/audio/' + track.id
    try {
      if (audio.current.getAttribute('src') !== src) audio.current.src = src
      audio.current.currentTime = Math.max(0, (row.at || 0) - (track.offset || 0))
      await audio.current.play()
      setPlaying(row.id)
    } catch (e) {
      if (e.name !== 'AbortError') {
        setPlaying('')
        setError('无法播放录音，请检查回放权限或网络')
      }
    }
  }

  const roleLabel = (roleId) => draft.roles.find((r) => r.roleId === roleId)?.label || '未分组'
  const attendance = m.speakerAttendance

  return (
    <section className="card speakerReview" id="speaker-review">
      <div className="row">
        <h2>
          共麦发言人核对 <small>{m.rows?.length || 0} 段</small>
        </h2>
        {attendance && (
          <small className="muted">
            已核实 {attendance.verifiedUids.length} 人 · 待核实角色 {attendance.unverifiedRoleCount} · 冲突{' '}
            {attendance.conflictSegmentCount} 段
          </small>
        )}
      </div>
      <p className="hint">
        共用麦克风下的发言归属按本场角色独立核对，仅用于追溯发言人与出席统计；
        <b>修改发言归属不会自动覆盖下方行动项已选负责人</b>。
      </p>
      {error && (
        <p className="warn" role="alert">
          {error}（未保存的修改已保留）
        </p>
      )}

      {(m.media || []).length > 0 && (
        <details className="sharedTracks" open>
          <summary>本场共用麦克风音轨 · 已选 {draft.sharedTrackIds.length} 条</summary>
          <div className="speakerTracks">
            {m.media.map((t, i) => (
              <label className="check" key={t.id}>
                <input
                  type="checkbox"
                  checked={draft.sharedTrackIds.includes(t.id)}
                  onChange={() => toggleTrack(t.id)}
                />
                {i + 1} · {t.speaker || '音轨 ' + t.id}
              </label>
            ))}
          </div>
        </details>
      )}

      <details className="speakerRoles" open>
        <summary>本场角色与目录成员映射 · {draft.roles.length} 个角色</summary>
        <p className="hint">以下角色仅在本场有效，不继承历史会议；未知归属请显式保留「未知」。</p>
        <div className="speakerRoleList">
          {draft.roles.map((r) => {
            return (
              <div className="speakerRoleRow" key={r.roleId}>
                <div className="row">
                  <b>{r.label}</b>
                  <small className="muted">{r.roleId}</small>
                  <small>
                    {statusNames[r.status] || r.status} · 置信度{' '}
                    {confidenceNames[r.confidence] || r.confidence}
                  </small>
                  {(r.candidateUids || []).length > 0 && (
                    <small>候选：{r.candidateUids.map((id) => user(id).name).join('、')}</small>
                  )}
                  {r.verifiedBy && (
                    <small className="muted">
                      {user(r.verifiedBy).name} 核实于 {fmt(r.verifiedAt)}
                    </small>
                  )}
                </div>
                <select
                  aria-label={r.label + ' 归属成员'}
                  value={r.mappedUid || (r.status === 'unverified' ? '__pending' : '')}
                  onChange={(e) => {
                    const uid = e.target.value || null
                    setRole(r.roleId, {
                      mappedUid: uid,
                      status: uid ? 'verified' : 'unknown',
                      confidence: uid ? 'high' : 'unknown',
                    })
                  }}
                >
                  {r.status === 'unverified' && (
                    <option value="__pending" disabled>
                      待核实
                    </option>
                  )}
                  <option value="">未知（不映射）</option>
                  {staff.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} · {u.department} ({u.id})
                    </option>
                  ))}
                </select>
                <select
                  aria-label={r.label + ' 置信度'}
                  value={r.confidence}
                  onChange={(e) => setRole(r.roleId, { confidence: e.target.value })}
                >
                  {Object.entries(confidenceNames).map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>
        <button className="text" onClick={addRole} disabled={draft.roles.length >= 26}>
          <Plus />
          新增本场角色
        </button>
      </details>

      <div className="row speakerFilters">
        <div className="inline">
          {filters.map(([key, text]) => (
            <button
              key={key}
              className={filter === key ? 'selected' : 'text'}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {text}
            </button>
          ))}
        </div>
        <small>
          {shown.length} / {viewSegments.length} 段
        </small>
      </div>

      <div className="speakerBatch">
        <label className="check">
          <input
            type="checkbox"
            checked={shown.length > 0 && shown.every((x) => selected.includes(x.row.id))}
            onChange={(e) => setSelected(e.target.checked ? shown.map((x) => x.row.id) : [])}
          />
          全选当前筛选
        </label>
        <select aria-label="批量确认归属" value={batchUid} onChange={(e) => setBatchUid(e.target.value)}>
          <option value="">批量标记为未知</option>
          {staff.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} · {u.department}
            </option>
          ))}
        </select>
        <button
          className="text"
          type="button"
          disabled={!selected.length || selected.length > 500}
          onClick={queueBatch}
        >
          <Check />
          批量确认所选 {selected.length} 段
        </button>
        {changes.batchConfirm && (
          <small className="speakerBatchPending">
            待保存批量确认：{changes.batchConfirm.targetIds.length} 项 →{' '}
            {changes.batchConfirm.mappedUid ? user(changes.batchConfirm.mappedUid).name : '未知'}
          </small>
        )}
      </div>

      {!!m.media?.length && (
        <audio
          ref={audio}
          controls
          preload="metadata"
          onEnded={() => setPlaying('')}
          className="speakerAudio"
        />
      )}
      <div className="speakerSegmentList">
        {shown.map(({ row, seg, status, confidence, mappedUid, verifiedBy, verifiedAt }) => {
          const track = trackFor(row)
          const name = mappedUid ? user(mappedUid).name : ''
          return (
            <div className={'speakerSegment ' + status} key={row.id}>
              <div className="row">
                <input
                  type="checkbox"
                  aria-label="选择片段"
                  checked={selected.includes(row.id)}
                  onChange={() => toggleSelect(row.id)}
                />
                <b>{name || roleLabel(seg.roleId)}</b>
                <span className={'speakerStatus ' + status}>{statusNames[status] || status}</span>
                <small className="muted">
                  原文 {seg.originalSpeaker || '未标注'} · 置信度 {confidenceNames[confidence] || confidence}
                </small>
                <small className="muted">{stamp(row.at)}</small>
                {track && (
                  <button className="text" type="button" onClick={() => play(row)} title="回听该片段音轨">
                    <Headphones size={14} />
                    {playing === row.id ? '播放中' : '回听'}
                  </button>
                )}
                {verifiedBy && (
                  <small className="muted">
                    {user(verifiedBy).name}
                    {verifiedAt ? ' · ' + fmt(verifiedAt) : ''}
                  </small>
                )}
              </div>
              <p>{row.text || '（原文已清理）'}</p>
              <div className="row speakerSegmentEdit">
                <select
                  aria-label="片段所属本场角色"
                  value={seg.roleId || ''}
                  onChange={(e) => {
                    const roleId = e.target.value || null
                    const role = draft.roles.find((r) => r.roleId === roleId)
                    setSegment(
                      row.id,
                      {
                        roleId,
                        mappedUid: role?.mappedUid ?? null,
                        status: role?.status ?? 'unverified',
                        confidence: role?.confidence ?? 'unknown',
                        verifiedBy: role?.verifiedBy,
                        verifiedAt: role?.verifiedAt,
                      },
                      { roleId },
                      true,
                    )
                  }}
                >
                  <option value="">未分组</option>
                  {draft.roles.map((r) => (
                    <option key={r.roleId} value={r.roleId}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="片段归属成员"
                  value={seg.mappedUid || ''}
                  onChange={(e) => {
                    const uid = e.target.value || null
                    setSegment(row.id, {
                      mappedUid: uid,
                      status: uid ? 'verified' : 'unknown',
                      confidence: uid ? 'high' : 'unknown',
                    })
                  }}
                >
                  <option value="">未知（不映射）</option>
                  {staff.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} · {u.department}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="片段核实状态"
                  value={seg.status}
                  onChange={(e) => {
                    const next = e.target.value
                    setSegment(row.id, {
                      status: next,
                      ...(next === 'verified' && !seg.mappedUid
                        ? {}
                        : next === 'unverified' || next === 'conflict' || next === 'unknown'
                          ? { mappedUid: null }
                          : {}),
                    })
                  }}
                >
                  {Object.entries(statusNames).map(([key, text]) => (
                    <option key={key} value={key} disabled={key === 'verified' && !seg.mappedUid}>
                      {text}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )
        })}
        {!shown.length && <p className="hint">当前筛选下没有片段。</p>}
      </div>

      <footer className="actions">
        <small className={dirty ? 'warn' : 'muted'}>
          {dirty ? '有未保存核对修改（失败时保留草稿）' : '核对结果已保存'}
        </small>
        <button type="button" disabled={busy} onClick={showPreview}>
          <ShieldCheck />
          预览影响
        </button>
        {dirty && (
          <button
            className="text"
            type="button"
            disabled={busy}
            onClick={() => {
              if (confirm('放弃本卡片未保存的核对修改并加载服务器版本？')) {
                baseRev.current = m.rev
                setDraft(initialDraft(m))
                setChanges(emptyChanges())
                setSelected([])
                setDirty(false)
                setPreview(null)
                setError('')
              }
            }}
          >
            <RefreshCw />
            放弃修改
          </button>
        )}
        <button className="primary" type="button" disabled={busy || !dirty} onClick={save}>
          <Save />
          保存核对结果
        </button>
      </footer>
      {preview && (
        <div className="speakerPreview" role="status">
          <b>
            将影响 {preview.affectedSegmentCount} 段原文，涉及 {preview.affectedItems.length} 条纪要草稿条目
          </b>
          <p>
            已核实出席人数：{preview.attendance.before} → {preview.attendance.after}（
            {preview.attendance.delta >= 0 ? '+' : ''}
            {preview.attendance.delta}）
            {preview.attendance.addedUids.length > 0 &&
              ' · 新增 ' + preview.attendance.addedUids.map((id) => user(id).name).join('、')}
            {preview.attendance.removedUids.length > 0 &&
              ' · 移除 ' + preview.attendance.removedUids.map((id) => user(id).name).join('、')}
          </p>
          {preview.affectedItems.length > 0 && (
            <ul>
              {preview.affectedItems.map((i) => (
                <li key={i.id}>
                  {kinds[i.kind] || i.kind} · {i.title}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
