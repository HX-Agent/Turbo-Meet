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

export function Attendance({ data }) {
  const { user } = useApp()
  const duration = (ms) => Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms / 1000) % 60) + ' 秒'
  return (
    <details className="card attendanceBlock">
      <summary>
        实际在线记录 · 内部 {data.members.length} 人 · 累计 {duration(data.ms)}
      </summary>
      <p>按连接区间合并，同一成员重连不重复计时。仅创建者可见。</p>
      {data.members.map(({ uid, ms }) => (
        <div className="row" key={uid}>
          <b>{user(uid).name}</b>
          <span>{duration(ms)}</span>
        </div>
      ))}
      <small>另有 {data.guestConnections} 次访客连接，未计入内部人时。</small>
      {!!data.incomplete && <p className="warn">{data.incomplete} 条记录不完整，仅计算可核实的时间。</p>}
    </details>
  )
}
