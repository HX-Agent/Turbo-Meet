import './review.css'
import React, { useState } from 'react'
import { api, stamp, fmt, useApp } from './common'

export function References({ item, rows, patch }) {
  const [q, search] = useState('')
  const [limit, more] = useState(20)
  const [open, toggle] = useState(false)
  if (!rows.length) return null
  const matches = open
    ? rows.filter((r) => !q || ((r.speaker || '') + r.text).toLowerCase().includes(q.trim().toLowerCase()))
    : []
  return (
    <details className="referencePicker" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{item.refs.length ? '调整原文引用' : '关联原文'}</summary>
      {open && (
        <>
          <input
            aria-label="筛选引用原文"
            type="search"
            placeholder="搜索发言人或原文"
            value={q}
            onChange={(e) => {
              search(e.target.value)
              more(20)
            }}
          />
          <div className="referenceRows">
            {matches.slice(0, limit).map((r) => (
              <label key={r.id}>
                <input
                  type="checkbox"
                  checked={item.refs.includes(r.id)}
                  disabled={item.refs.length >= 200 && !item.refs.includes(r.id)}
                  onChange={(e) =>
                    patch(item.id, {
                      refs: e.target.checked ? [...item.refs, r.id] : item.refs.filter((x) => x !== r.id),
                    })
                  }
                />
                <span>
                  <small>
                    {r.speaker || '会议记录'} · {stamp(r.at)}
                  </small>
                  <br />
                  {r.text}
                </span>
              </label>
            ))}
            {!matches.length && <small>没有匹配的发言</small>}
            {matches.length > limit && (
              <button type="button" onClick={() => more(limit + 20)}>
                显示更多
              </button>
            )}
          </div>
        </>
      )}
    </details>
  )
}

export function Decision({ item, m }) {
  const { user, run, busy } = useApp()
  const sign = item.confirmation
  if (sign)
    return (
      <p className="decisionSigned">
        已签认 · {user(sign.by).name} · {fmt(sign.at)}
      </p>
    )
  if (item.state !== 'include') return null
  return (
    <div className="row">
      <small>{m.purged ? '未签认 · 原文已到期' : '待授权人签认 · 尚未生效'}</small>
      {m.permissions?.sign && item.refs.length > 0 && (
        <button
          disabled={busy}
          onClick={() => {
            if (
              confirm(
                '确认已核对原文，并以本人身份签认「' +
                  item.title +
                  '」为项目「' +
                  m.project_id +
                  '」的正式决策？',
              )
            )
              run(() =>
                api('meetings/' + m.id + '/sign-decision', { rev: m.rev, item_id: item.id, confirm: true }),
              )
          }}
        >
          签认决策
        </button>
      )}
    </div>
  )
}

const roleStatusNames = {
  verified: '已核实',
  unverified: '未核实',
  unknown: '未知',
  conflict: '冲突',
}
const localMinute = (ms) => (ms == null ? '' : new Date(ms + 28800000).toISOString().slice(0, 16))
const fmtDurationMin = (ms) => {
  if (!ms || ms <= 0) return '0 分钟'
  const mins = Math.max(1, Math.round(ms / 60000))
  if (mins < 60) return mins + ' 分钟'
  const h = Math.floor(mins / 60),
    m = mins % 60
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
}

const TIME_REASONS = ['忘点结束会议', '提前散会', '按实际开会时间补录']
const MEMBER_REASONS = ['线下共用电脑参会', '会议室旁听参会', '误进房间/挂机']
const SHARED_REASONS = ['多人共用一台电脑', '会议室公用终端']

export function Attendance({ meeting }) {
  const { user, users, run, busy, toast } = useApp()
  const [editOpen, setEditOpen] = useState(false)
  const [tab, setTab] = useState('time')

  // Tab 1: time
  const [actualStart, setActualStart] = useState(null)
  const [actualEnd, setActualEnd] = useState(null)
  const [timeReason, setTimeReason] = useState('')

  // Tab 2: manual attendee
  const [targetUid, setTargetUid] = useState('')
  const [action, setAction] = useState('verified')
  const [memberReason, setMemberReason] = useState('')

  // Tab 3: shared device
  const facts = meeting.attendanceFacts || {}
  const savedSharedIds = facts.sharedDeviceSubjectIds || []
  const [sharedDraft, setSharedDraft] = useState(null)
  const [sharedReason, setSharedReason] = useState('')

  const data = meeting.attendance
  const review = meeting.speakerReview?.version === 1 ? meeting.speakerReview : null
  const manual = facts.manualAttendees || []
  const roles = review?.roles || []
  const activeSharedIds = sharedDraft ?? savedSharedIds
  const subjects = [...new Set([...(data?.members || []).map((x) => x.uid), ...savedSharedIds])]

  const start = facts.actualStartMs === undefined ? meeting.started : facts.actualStartMs
  const end =
    facts.actualEndMs === undefined
      ? meeting.imported && !meeting.started
        ? null
        : meeting.ended
      : facts.actualEndMs
  const effectiveDurationMs = start && end && end > start ? end - start : null

  // Compute readable attendee chips for summary
  const manualMap = new Map(manual.map((entry) => [entry.uid, entry]))
  const onlineMap = new Map((data?.members || []).map((x) => [x.uid, x.ms]))
  const roleVerifiedUids = new Set(
    roles.filter((r) => r.status === 'verified' && r.mappedUid).map((r) => r.mappedUid),
  )
  const unverifiedRoleCount = roles.filter((r) => r.status === 'unverified').length

  const summaryPeople = []
  const seenUids = new Set()
  for (const uid of new Set([...onlineMap.keys(), ...roleVerifiedUids, ...manualMap.keys()])) {
    if (seenUids.has(uid)) continue
    seenUids.add(uid)
    const mEntry = manualMap.get(uid)
    const isShared = savedSharedIds.includes(uid)
    const onlineMs = onlineMap.get(uid)
    if (mEntry?.status === 'excluded') {
      summaryPeople.push({ uid, tag: '已排除', excluded: true })
    } else if (mEntry?.status === 'verified') {
      summaryPeople.push({ uid, tag: '人工补录', counted: true })
    } else if (isShared) {
      summaryPeople.push({ uid, tag: '共用设备（待核对具体参会人）', counted: false, shared: true })
    } else if (roleVerifiedUids.has(uid) && !onlineMs) {
      summaryPeople.push({ uid, tag: '共麦核实', counted: true })
    } else {
      summaryPeople.push({
        uid,
        tag: onlineMs ? '系统记录 · ' + fmtDurationMin(onlineMs) : '系统记录',
        counted: true,
      })
    }
  }
  const countedCount = summaryPeople.filter((p) => p.counted).length

  const sharedChanged =
    sharedDraft !== null &&
    JSON.stringify([...sharedDraft].sort()) !== JSON.stringify([...savedSharedIds].sort())

  const patchFacts = (reasonText, patch, message, onSaved) => {
    if (!reasonText.trim()) {
      toast('请填写修改原因')
      return
    }
    run(async () => {
      await api('meetings/' + encodeURIComponent(meeting.id) + '/attendance-facts', {
        rev: meeting.rev,
        reason: reasonText.trim(),
        ...patch,
      })
      onSaved?.()
      toast(message)
    })
  }

  return (
    <details className="card attendanceBlock">
      <summary className="attendanceSummaryHead">
        <b>参会人数与时长核对</b>
        <span className="attendanceSummaryStat">
          计入月度统计：{countedCount} 人 · {effectiveDurationMs ? fmtDurationMin(effectiveDurationMs) : '时长未确认'}
        </span>
      </summary>

      <p className="hint attendanceIntro">
        仅用于月度开会统计。如因忘点结束、多人共用电脑或线下旁听导致统计不准，可在下方手动修正。
      </p>

      {/* 当前统计口径总览 */}
      <div className="attendanceOverview">
        <div className="attendanceStatGrid">
          <div className="attendanceStatBox">
            <small>实际开会时长</small>
            <strong>{effectiveDurationMs ? fmtDurationMin(effectiveDurationMs) : '未记录'}</strong>
            {start && end && (
              <span>
                {fmt(start)} – {fmt(end)}
              </span>
            )}
          </div>
          <div className="attendanceStatBox">
            <small>当前计入人数</small>
            <strong>{countedCount} 人</strong>
            <span>
              {data?.guestConnections ? `另含访客连接 ${data.guestConnections} 次（不计入内部人时）` : '仅统计内部有效参会人'}
            </span>
          </div>
        </div>

        {!!summaryPeople.length && (
          <div className="attendancePeopleList">
            {summaryPeople.map((p) => (
              <span
                key={p.uid}
                className={
                  'attendanceChip' +
                  (p.excluded ? ' excluded' : p.shared ? ' shared' : '')
                }
              >
                <b>{user(p.uid).name}</b>
                <small>{p.tag}</small>
              </span>
            ))}
          </div>
        )}

        {!!data?.incomplete && (
          <p className="warn attendancePlainWarn">
            有 {data.incomplete} 次连接因掉线未记录到退出时间，已按最后在线时间估算。如时长明显偏长，请在下方修正。
          </p>
        )}

        {!!roles.length && (
          <p className="attendanceLinkHint">
            {unverifiedRoleCount > 0
              ? `本场有 ${unverifiedRoleCount} 个共麦角色待核实，请先在上方「共麦发言人核对」中确认对应成员。`
              : `上方「共麦发言人核对」已确认 ${roleVerifiedUids.size} 位发言人。`}
          </p>
        )}
      </div>

      {/* 手动修正折叠区 */}
      <div className="attendanceEditToggle">
        <button type="button" className="text" onClick={() => setEditOpen((v) => !v)}>
          {editOpen ? '收起手动修正 ▲' : '时长或人数不准？点击手动修正 ▼'}
        </button>
      </div>

      {editOpen && (
        <div className="attendanceEditor">
          <div className="attendanceTabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'time'}
              className={tab === 'time' ? 'on' : ''}
              onClick={() => setTab('time')}
            >
              修正时长
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'members'}
              className={tab === 'members' ? 'on' : ''}
              onClick={() => setTab('members')}
            >
              补录 / 排除人员
            </button>
            {!!subjects.length && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'shared'}
                className={tab === 'shared' ? 'on' : ''}
                onClick={() => setTab('shared')}
              >
                标记共用设备
              </button>
            )}
          </div>

          {tab === 'time' && (
            <div className="attendanceTabPanel">
              <div className="attendanceForm">
                <label>
                  实际开始（北京时间）
                  <input
                    type="datetime-local"
                    disabled={busy}
                    value={actualStart ?? localMinute(start)}
                    onChange={(e) => setActualStart(e.target.value)}
                  />
                </label>
                <label>
                  实际结束（北京时间）
                  <input
                    type="datetime-local"
                    disabled={busy}
                    value={actualEnd ?? localMinute(end)}
                    onChange={(e) => setActualEnd(e.target.value)}
                  />
                </label>
              </div>
              <div className="reasonField">
                <label>
                  修改原因（必填，用于统计审计）
                  <input
                    value={timeReason}
                    disabled={busy}
                    onChange={(e) => setTimeReason(e.target.value)}
                    maxLength={600}
                    placeholder="例如：忘点结束会议，实际 19:00 已散会"
                  />
                </label>
                <div className="quickReasons">
                  {TIME_REASONS.map((r) => (
                    <button key={r} type="button" onClick={() => setTimeReason(r)}>
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              <div className="tabActionRow">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !timeReason.trim() || (actualStart === null && actualEnd === null)}
                  onClick={() =>
                    patchFacts(
                      timeReason,
                      {
                        ...(actualStart !== null && {
                          actualStartMs: actualStart ? Date.parse(actualStart + '+08:00') : null,
                        }),
                        ...(actualEnd !== null && {
                          actualEndMs: actualEnd ? Date.parse(actualEnd + '+08:00') : null,
                        }),
                      },
                      '实际开会时长已修正',
                      () => {
                        setActualStart(null)
                        setActualEnd(null)
                        setTimeReason('')
                      },
                    )
                  }
                >
                  保存时长修正
                </button>
                {(actualStart === null && actualEnd === null) || !timeReason.trim() ? (
                  <small className="muted">
                    {actualStart === null && actualEnd === null
                      ? '请先调整开始或结束时间'
                      : '请填写或点选修改原因'}
                  </small>
                ) : null}
              </div>
            </div>
          )}

          {tab === 'members' && (
            <div className="attendanceTabPanel">
              <div className="attendanceForm">
                <label>
                  选择同事
                  <select
                    name="uid"
                    value={targetUid}
                    disabled={busy}
                    onChange={(e) => setTargetUid(e.target.value)}
                  >
                    <option value="">请选择内部成员…</option>
                    {(users || [])
                      .filter((u) => !u.disabled)
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} · {u.department || u.id}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  调整方式
                  <select value={action} disabled={busy} onChange={(e) => setAction(e.target.value)}>
                    <option value="verified">补录参会（线下同坐 / 未登录）</option>
                    <option value="excluded">排除统计（挂机 / 误进房间）</option>
                  </select>
                </label>
              </div>
              <div className="reasonField">
                <label>
                  调整原因（必填，用于统计审计）
                  <input
                    value={memberReason}
                    disabled={busy}
                    onChange={(e) => setMemberReason(e.target.value)}
                    maxLength={600}
                    placeholder="例如：与林知远共用会议室电脑参会"
                  />
                </label>
                <div className="quickReasons">
                  {MEMBER_REASONS.map((r) => (
                    <button key={r} type="button" onClick={() => setMemberReason(r)}>
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              <div className="tabActionRow">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !targetUid || !memberReason.trim()}
                  onClick={() =>
                    patchFacts(
                      memberReason,
                      { manualAttendees: [{ uid: targetUid, status: action }] },
                      '参会人员调整已保存',
                      () => {
                        setTargetUid('')
                        setMemberReason('')
                      },
                    )
                  }
                >
                  保存人员调整
                </button>
                {!targetUid || !memberReason.trim() ? (
                  <small className="muted">{!targetUid ? '请先选择同事' : '请填写或点选调整原因'}</small>
                ) : null}
              </div>

              {!!manual.length && (
                <div className="attendanceHistory">
                  <b>已有调整记录</b>
                  {manual.map((entry) => (
                    <div className="row" key={entry.uid}>
                      <span>
                        {user(entry.uid).name} · {entry.status === 'verified' ? '补录参会' : '已排除'}
                      </span>
                      <small className="muted">
                        {user(entry.by).name} · {fmt(entry.at)} · {entry.reason}
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'shared' && !!subjects.length && (
            <div className="attendanceTabPanel">
              <small className="stepNote">
                若多人围着某位同事的电脑开会，请勾选该账号。标记为共用设备后不会自动算多人，请在「补录/排除人员」或上方「共麦核对」中确认实际参会人。
              </small>
              <div className="sharedDeviceList">
                {subjects.map((subject) => (
                  <label className="check" key={subject}>
                    <input
                      type="checkbox"
                      checked={activeSharedIds.includes(subject)}
                      disabled={busy}
                      onChange={(e) => {
                        const base = sharedDraft ?? savedSharedIds
                        setSharedDraft(
                          e.target.checked
                            ? [...new Set([...base, subject])]
                            : base.filter((x) => x !== subject),
                        )
                      }}
                    />
                    <span>
                      {user(subject).name}（{subject}）的登录设备
                    </span>
                  </label>
                ))}
              </div>
              <div className="reasonField">
                <label>
                  标记原因（必填，用于统计审计）
                  <input
                    value={sharedReason}
                    disabled={busy}
                    onChange={(e) => setSharedReason(e.target.value)}
                    maxLength={600}
                    placeholder="例如：3 位同事共用会议室电脑入会"
                  />
                </label>
                <div className="quickReasons">
                  {SHARED_REASONS.map((r) => (
                    <button key={r} type="button" onClick={() => setSharedReason(r)}>
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              <div className="tabActionRow">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !sharedChanged || !sharedReason.trim()}
                  onClick={() =>
                    patchFacts(
                      sharedReason,
                      { sharedDeviceSubjectIds: activeSharedIds },
                      '共用设备标记已保存',
                      () => {
                        setSharedDraft(null)
                        setSharedReason('')
                      },
                    )
                  }
                >
                  保存共用设备标记
                </button>
                {!sharedChanged || !sharedReason.trim() ? (
                  <small className="muted">
                    {!sharedChanged ? '请先勾选或取消共用设备' : '请填写或点选标记原因'}
                  </small>
                ) : null}
              </div>
            </div>
          )}
        </div>
      )}
    </details>
  )
}
