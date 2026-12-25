import React, { useEffect, useState } from 'react'
import { ArrowUpRight, ChevronDown, History, Link2, RotateCw } from 'lucide-react'
import { api, day, fmt, kinds, stateNames, useApp } from './common'
import './issues.css'

const keyOf = (e) => JSON.stringify([e.mid, e.item])
const identity = (e) => ({ mid: e.mid, item: e.item })
function Source({ entry: e }) {
  return (
    <a
      className="crossSource"
      href={'#/meeting/' + encodeURIComponent(e.mid) + '/' + encodeURIComponent(e.item)}
      target="_blank"
      rel="noreferrer"
    >
      {day(e.start)} · {e.meeting} · {e.manual ? '人工补录' : e.evidence ? '查看原文' : '查看纪要'}{' '}
      <ArrowUpRight size={13} />
    </a>
  )
}

function Progress({ e, issue, save }) {
  const { user, busy, setPanel } = useApp()
  const [previous, choose] = useState('')
  const older = issue.updates.filter(
    (u) =>
      u.signed && u.mid !== e.mid && !u.replacedBy && issue.updates.indexOf(u) < issue.updates.indexOf(e),
  )
  const replaces = issue.updates.find((u) => u.link && u.link === e.replaces)
  return (
    <li className={e.replacedBy ? 'replaced' : e.signed ? 'confirmed' : ''}>
      <span className="issueTag">
        {e.kind === 'decision'
          ? e.replacedBy
            ? '已被替代'
            : e.signed
              ? '已签认'
              : '待签认'
          : e.sameTask
            ? '同一任务更新'
            : kinds[e.kind]}
      </span>
      <b>{e.title}</b>
      {e.reason && <p>{e.reason}</p>}
      {e.signed && (
        <small>
          签认人 {user(e.signed.by).name} · {fmt(e.signed.at)}
        </small>
      )}
      {replaces && (
        <p>
          替代「{replaces.title}」 · {user(e.change.by).name} 于 {fmt(e.change.at)} 确认
        </p>
      )}
      {e.task && (
        <div>
          <button className="text" onClick={() => setPanel({ task: e.task.id })}>
            {stateNames[e.task.status]} · {user(e.task.owner).name} · {e.task.due} 截止{' '}
            <ArrowUpRight size={14} />
          </button>
        </div>
      )}
      <Source entry={e} />
      {e.canReplace && !e.replaces && older.length > 0 && (
        <details className="issueChange">
          <summary>标记替代旧决策</summary>
          <select aria-label="要替代的已签认决策" value={previous} onChange={(ev) => choose(ev.target.value)}>
            <option value="">选择已签认的旧决策</option>
            {older.map((u) => (
              <option key={u.link} value={u.link}>
                {day(u.start)} · {u.title}
              </option>
            ))}
          </select>
          <button
            disabled={busy || !older.some((u) => u.link === previous)}
            onClick={() => {
              const old = older.find((u) => u.link === previous)
              if (old && confirm('确认「' + e.title + '」替代「' + old.title + '」？两份原纪要均会保留。'))
                save({ action: 'replace', link: e.link, previous }, '决策变更已记录')
            }}
          >
            确认替代
          </button>
        </details>
      )}
      {e.canUndo && (
        <button
          className="text"
          disabled={busy}
          onClick={() => {
            if (confirm('撤销本次替代关系？两项签认仍保留。'))
              save(
                { action: 'undo', link: e.link, previous: e.replaces, event: e.change.event },
                '已撤销替代关系',
              )
          }}
        >
          撤销替代
        </button>
      )}
      {e.removable && !e.replacedBy && !e.replaces && (
        <button
          className="text"
          disabled={busy}
          onClick={() => {
            if (confirm('仅解除与本问题的关联，保留原纪要与任务。继续？'))
              save({ action: 'unlink', link: e.link }, '已解除关联')
          }}
        >
          解除关联
        </button>
      )}
    </li>
  )
}
function Issue({ issue: r, m, save }) {
  const { uid, busy, user, run, toast } = useApp()
  const [pick, setPick] = useState('')
  const choices =
    m && m.host === uid && r.selectable
      ? m.items
          .filter(
            (i) =>
              i.state === 'include' &&
              i.kind !== 'purpose' &&
              !(i.kind === 'question' && r.mid === m.id) &&
              !r.updates.some((e) => e.mid === m.id && e.item === i.id),
          )
          .sort((a, b) => Number(r.candidates.includes(b.id)) - Number(r.candidates.includes(a.id)))
      : []
  const selected = choices.find((i) => i.id === pick)
  const resolve = () => {
    const reason = prompt(
      r.resolution
        ? '说明为什么重新跟踪。说明对原会议成员可见。'
        : '填写处理结论。原会议成员可见，请勿复制受限会议内容。',
    )
    if (!reason?.trim()) return
    run(async () => {
      await api('meetings/' + r.mid + '/resolve', {
        rev: r.rev,
        item_id: r.item,
        reason,
        reopen: !!r.resolution,
      })
      toast(r.resolution ? '已重新跟踪' : '已关闭问题')
    })
  }
  return (
    <details className="issueLine">
      <summary>
        <span className={'issueTag ' + (r.resolution ? 'closed' : '')}>
          {r.resolution ? '已关闭' : '跟踪中'}
        </span>
        <strong>{r.title}</strong>
        <small>
          {r.candidates.length && choices.length ? '建议关联 · ' : ''}
          {r.count} 场
        </small>
        <ChevronDown size={15} />
      </summary>
      <div className="issueBody">
        <Source entry={r} />
        {choices.length > 0 && (
          <div className="issueLink">
            <select
              aria-label="关联本次会议条目"
              value={selected?.id || ''}
              onChange={(e) => setPick(e.target.value)}
            >
              <option value="">选择本次会议条目</option>
              {choices.map((i) => (
                <option key={i.id} value={i.id}>
                  {r.candidates.includes(i.id) ? '建议 · ' : ''}
                  {kinds[i.kind]} · {i.title}
                </option>
              ))}
            </select>
            <button
              disabled={!selected || busy}
              onClick={() => {
                save(
                  { action: 'link', issue: identity(r), source: { mid: m.id, item: selected.id } },
                  '已关联到问题',
                )
                setPick('')
              }}
            >
              <Link2 size={14} />
              确认关联
            </button>
          </div>
        )}
        {r.updates.length > 0 && (
          <ol>
            {r.updates.map((e) => (
              <Progress key={keyOf(e)} issue={r} e={e} save={save} />
            ))}
          </ol>
        )}
        {r.history.length > 0
          ? r.history.map((h, n) => (
              <p key={n}>
                <small>
                  {fmt(h.time)} · {user(h.by).name} · {h.action === 'close' ? '关闭' : '重开'}
                </small>
                　{h.reason}
              </p>
            ))
          : r.resolution && <p>已关闭 · {r.resolution.reason}</p>}
        {r.manage && (
          <button className="text" disabled={busy} onClick={resolve}>
            {r.resolution ? '重新跟踪' : '关闭问题'}
          </button>
        )}
      </div>
    </details>
  )
}

export function IssuePanel({ project, meeting: m }) {
  const { uid, meetings, busy, run, toast } = useApp()
  const [open, toggle] = useState(false)
  const [q, search] = useState('')
  const [filter, select] = useState('all')
  const [result, setResult] = useState(null)
  const [again, retry] = useState(0)
  const mid = m?.id || ''
  const path = 'issues?' + new URLSearchParams({ project, mid })
  const scope = JSON.stringify([
    path,
    uid,
    meetings.filter((x) => x.project_id === project && x.status === 'published').map((x) => [x.id, x.rev]),
  ])
  const current = result?.scope === scope ? result : null
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    api(path, undefined, { signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setResult({ scope, rows })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setResult({ scope, error: e.message })
      })
    return () => controller.abort()
  }, [scope, path, open, meetings, again])
  const rows = (current?.rows || [])
    .filter((r) => {
      if (filter === 'open' && r.resolution) return false
      if (filter === 'changed' && !r.updates.some((e) => e.replaces)) return false
      if (
        filter === 'related' &&
        !r.candidates.length &&
        r.mid !== mid &&
        !r.updates.some((e) => e.mid === mid)
      )
        return false
      return [r, ...r.updates].some((e) =>
        [e.title, e.meeting, e.reason].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
      )
    })
    .sort((a, b) => Number(!!b.candidates.length) - Number(!!a.candidates.length))
  const save = (cmd, msg) =>
    run(async () => {
      await api('issues', { project, ...cmd })
      retry((n) => n + 1)
      toast(msg)
    })
  return (
    <section className={'issuePanel ' + (m ? 'card' : 'inProject')} aria-label="项目问题跟踪">
      <button className="issueHeader" aria-expanded={open} onClick={() => toggle(!open)}>
        <History size={18} />
        <strong>{m ? '跨会跟踪' : '问题跟踪'}</strong>
        <small>{m ? '关联项目中的未决问题' : '查看关联会议、决策与任务'}</small>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="issueList">
          <div className="issueFilters">
            <input
              type="search"
              aria-label="搜索项目问题"
              value={q}
              placeholder="搜索问题、进展或会议"
              onChange={(e) => search(e.target.value)}
            />
            <select aria-label="筛选问题" value={filter} onChange={(e) => select(e.target.value)}>
              <option value="all">全部问题</option>
              <option value="open">跟踪中</option>
              <option value="changed">决策有变更</option>
              {m && <option value="related">与本次相关</option>}
            </select>
            <button
              className="icon"
              aria-label="刷新问题"
              disabled={busy}
              onClick={() => retry((n) => n + 1)}
            >
              <RotateCw size={15} />
            </button>
          </div>
          {!current ? (
            <p>正在查询…</p>
          ) : current.error ? (
            <p className="warn" role="alert">
              {current.error}
            </p>
          ) : (
            <>
              <small>
                仅显示你可见的已发布记录。
                {m && m.host === uid ? '展开问题，选择本次条目关联。' : '可从已发布的会议纪要中添加关联。'}
              </small>
              {rows.length ? (
                rows.map((r) => <Issue key={keyOf(r)} issue={r} m={m} save={save} />)
              ) : (
                <p>{q || filter !== 'all' ? '没有匹配的问题' : '该项目暂无已发布的未决问题。'}</p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
