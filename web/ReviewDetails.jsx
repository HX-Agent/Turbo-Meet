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
const localDateTime = (ms) => (ms == null ? '' : new Date(ms + 28800000).toISOString().slice(0, 23))

export function Attendance({ meeting }) {
  const { user, users, run, busy, toast } = useApp()
  const [reason, setReason] = useState('')
  const [targetUid, setTargetUid] = useState('')
  const [action, setAction] = useState('verified')
  const [actualStart, setActualStart] = useState(null)
  const [actualEnd, setActualEnd] = useState(null)
  const data = meeting.attendance
  const duration = (ms) => Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms / 1000) % 60) + ' 秒'
  const facts = meeting.attendanceFacts || {}
  const review = meeting.speakerReview?.version === 1 ? meeting.speakerReview : null
  const sharedIds = facts.sharedDeviceSubjectIds || []
  const manual = facts.manualAttendees || []
  const roles = review?.roles || []
  const subjects = [...new Set([...(data?.members || []).map((x) => x.uid), ...sharedIds])]
  const start = facts.actualStartMs === undefined ? meeting.started : facts.actualStartMs
  const end =
    facts.actualEndMs === undefined
      ? meeting.imported && !meeting.started
        ? null
        : meeting.ended
      : facts.actualEndMs
  const patchFacts = (patch, message, onSaved) => {
    if (!reason.trim()) {
      toast('请先填写核实原因')
      return
    }
    run(async () => {
      await api('meetings/' + encodeURIComponent(meeting.id) + '/attendance-facts', {
        rev: meeting.rev,
        reason: reason.trim(),
        ...patch,
      })
      setReason('')
      onSaved?.()
      toast(message)
    })
  }
  return (
    <details className="card attendanceBlock">
      <summary>
        <b>出席事实核实</b>
      </summary>
      {data && <p>内部账号在线时长合计 {duration(data.ms)}，同一账号的重叠连接区间只计一次。</p>}
      {data?.members.map(({ uid, ms }) => (
        <div className="row" key={uid}>
          <b>{user(uid).name}</b>
          <span>{duration(ms)}</span>
        </div>
      ))}
      {data && <small>访客连接 {data.guestConnections} 次。</small>}
      {!!data?.incomplete && <p className="warn">{data.incomplete} 条记录不完整，仅计算可核实的时间。</p>}
      <div className="attendanceVerify">
        <label className="attendanceReason">
          核实原因（必填）
          <input
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            maxLength={600}
            placeholder="说明依据，例如共用设备核对结果"
          />
        </label>
        <div className="attendanceForm">
          <label>
            实际开始（北京时间）
            <input
              type="datetime-local"
              step="0.001"
              disabled={busy}
              value={actualStart ?? localDateTime(start)}
              onChange={(e) => setActualStart(e.target.value)}
            />
          </label>
          <label>
            实际结束（北京时间）
            <input
              type="datetime-local"
              step="0.001"
              disabled={busy}
              value={actualEnd ?? localDateTime(end)}
              onChange={(e) => setActualEnd(e.target.value)}
            />
          </label>
          <button
            disabled={busy || !reason.trim() || (actualStart === null && actualEnd === null)}
            onClick={() =>
              patchFacts(
                {
                  ...(actualStart !== null && {
                    actualStartMs: actualStart ? Date.parse(actualStart + '+08:00') : null,
                  }),
                  ...(actualEnd !== null && {
                    actualEndMs: actualEnd ? Date.parse(actualEnd + '+08:00') : null,
                  }),
                },
                '实际起止时间已保存',
                () => {
                  setActualStart(null)
                  setActualEnd(null)
                },
              )
            }
          >
            保存实际时间
          </button>
        </div>
        {!!subjects.length && (
          <div className="attendanceVerifyGroup">
            <b>连接账号 · 标记共用设备</b>
            {subjects.map((subject) => (
              <label key={subject}>
                <input
                  type="checkbox"
                  checked={sharedIds.includes(subject)}
                  disabled={busy}
                  onChange={(e) =>
                    patchFacts(
                      {
                        sharedDeviceSubjectIds: e.target.checked
                          ? [...new Set([...sharedIds, subject])]
                          : sharedIds.filter((x) => x !== subject),
                      },
                      '共用设备标记已更新',
                    )
                  }
                />
                <span>
                  {user(subject).name}（{subject}）· 共用设备不自动展开为多人
                </span>
              </label>
            ))}
          </div>
        )}
        {!!roles.length && (
          <div className="attendanceVerifyGroup">
            <b>声源核实状态（只读）</b>
            {roles.map((role) => (
              <div className="row" key={role.roleId}>
                <span>
                  {role.label || role.roleId} · {roleStatusNames[role.status] || role.status}
                </span>
                <small>
                  {role.mappedUid ? '映射：' + user(role.mappedUid).name : '未映射'}
                  {role.candidateUids?.length
                    ? ' · 候选：' + role.candidateUids.map((x) => user(x).name).join('、')
                    : ''}
                </small>
              </div>
            ))}
          </div>
        )}
        {!!manual.length && (
          <div className="attendanceVerifyGroup">
            <b>人工补录 / 排除记录</b>
            {manual.map((entry) => (
              <div className="row" key={entry.uid}>
                <span>
                  {user(entry.uid).name} · {entry.status === 'verified' ? '补录核实' : '排除'}
                </span>
                <small>
                  {user(entry.by).name} · {fmt(entry.at)} · {entry.reason}
                </small>
              </div>
            ))}
          </div>
        )}
        <form
          className="attendanceForm"
          onSubmit={(e) => {
            e.preventDefault()
            if (!targetUid || !reason.trim()) return
            patchFacts({ manualAttendees: [{ uid: targetUid, status: action }] }, '出席核实事实已保存')
          }}
        >
          <label>
            成员
            <select name="uid" value={targetUid} disabled={busy} onChange={(e) => setTargetUid(e.target.value)} required>
              <option value="">选择内部成员</option>
              {(users || [])
                .filter((u) => !u.disabled)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            操作
            <select value={action} disabled={busy} onChange={(e) => setAction(e.target.value)}>
              <option value="verified">补录核实出席</option>
              <option value="excluded">排除出席</option>
            </select>
          </label>
          <button disabled={busy || !targetUid || !reason.trim()}>保存出席事实</button>
        </form>
      </div>
    </details>
  )
}
