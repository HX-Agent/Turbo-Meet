import React, { useState, useEffect } from 'react'
import { Video, CalendarPlus, FileUp, ChevronLeft, ChevronRight, Plus, BarChart3 } from 'lucide-react'
import { api, day, time, go, MeetingRow, TaskRow, Empty, useApp, stateNames, overdue } from './common'
function Wave() {
  return (
    <svg className="wave" viewBox="0 0 630 230" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="beam">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".37" stopColor="#ded6ff" stopOpacity=".8" />
          <stop offset=".64" stopColor="#fff" />
          <stop offset=".93" stopColor="#a3f5ff" />
        </linearGradient>
      </defs>
      {Array.from({ length: 43 }, (_, i) => {
        const a = i / 42
        return (
          <path
            key={i}
            fill="none"
            stroke="url(#beam)"
            opacity={0.26 + a * 0.34}
            strokeWidth={i % 5 === 0 ? 1.3 : 0.68}
            d={
              'M0 ' +
              (127 + 65 * a) +
              ' C 135 ' +
              (103 + 178 * a) +
              ' 188 ' +
              (92 - 152 * a) +
              ' 300 ' +
              (141 - 3 * a) +
              ' S 451 ' +
              (8 + 213 * a) +
              ' 524 ' +
              (84 - 42 * a) +
              ' S 640 ' +
              (74 + 97 * a) +
              ' 682 ' +
              (119 - 134 * a)
            }
          />
        )
      })}
      {Array.from({ length: 80 }, (_, i) => {
        const h = (10 + 39 * Math.sin(i * 0.16) ** 2) * (Math.sin(i * 21) ** 2 + 0.23)
        return (
          <rect
            key={i}
            x={75 + 7 * i}
            width="2.3"
            y={123 - h / 2}
            height={h}
            fill="#fff"
            opacity=".23"
            rx="2"
          />
        )
      })}
    </svg>
  )
}
function Calendar() {
  const { meetings, setPanel } = useApp()
  const schedule = meetings
    .filter((m) => ['scheduled', 'live'].includes(m.status))
    .sort((a, b) => a.start - b.start)
  const [date, setDate] = useState(() => day(schedule.find((m) => m.start > Date.now())?.start))
  const d = new Date(date),
    monday = +d - ((d.getUTCDay() + 6) % 7) * 86400000
  const today = schedule.filter((m) => day(m.start) === date)
  return (
    <section className="card calendar">
      <div className="row">
        <h2>会议日程</h2>
        <div className="inline">
          <button className="icon" title="上一周" onClick={() => setDate(day(+d - 604800000))}>
            <ChevronLeft />
          </button>
          <b>{d.getUTCMonth() + 1} 月</b>
          <button className="text" onClick={() => setDate(day())}>
            今天
          </button>
          <button className="icon" title="下一周" onClick={() => setDate(day(+d + 604800000))}>
            <ChevronRight />
          </button>
        </div>
      </div>
      <div className="week">
        {[...'一二三四五六日'].map((s, i) => {
          const v = day(monday + i * 86400000)
          return (
            <button
              key={v}
              className={v === date ? 'focus' : v === day() ? 'today' : ''}
              onClick={() => setDate(v)}
            >
              <small>{s}</small>
              <strong>{Number(v.slice(-2))}</strong>
              <em className={schedule.some((m) => day(m.start) === v) ? 'dot' : ''} />
            </button>
          )
        })}
      </div>
      {today.length ? (
        today.map((m, i) => (
          <button key={m.id} className={'appointment a' + (i % 3)} onClick={() => go('meeting/' + m.id)}>
            <strong>{time(m.start)}</strong>
            <span className="grow">
              <b>{m.title}</b>
              <small>
                {m.duration} 分钟 · {m.participants.length + 1} 人
              </small>
            </span>
          </button>
        ))
      ) : (
        <button className="text addtime" onClick={() => setPanel({ create: 'schedule', date })}>
          <Plus />
          预约当天会议
        </button>
      )}
    </section>
  )
}
export function Dashboard() {
  const { user, uid, meetings, tasks, setPanel } = useApp()
  const [tab, setTab] = useState('全部')
  const live = meetings.filter((m) => m.status === 'live')
  const reviews = meetings.filter((m) => m.status === 'review' && (m.host === uid || m.chair === uid))
  const pending = tasks
    .filter((t) => t.owner === uid && !['done', 'cancelled'].includes(t.status))
    .sort((a, b) => a.due.localeCompare(b.due))
  const recent = [
    ...live,
    ...reviews,
    ...meetings
      .filter((m) => !live.includes(m) && !reviews.includes(m) && m.status !== 'cancelled')
      .sort((a, b) => b.updated - a.updated),
  ]
  const h = Number(time(Date.now()).slice(0, 2))
  return (
    <>
      <div className="hero">
        <Wave />
        <div className="heroContent">
          <h1>
            {h < 6 ? '夜深了' : h < 12 ? '上午好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好'}，
            {user(uid).name}
          </h1>
          <p>
            你有 <strong>{reviews.length}</strong> 份纪要待审核，<strong>{pending.length}</strong>{' '}
            项任务待跟进
          </p>
          <div className="inline">
            <button onClick={() => setPanel({ create: 'now' })}>
              <Video />
              发起会议
            </button>
            <button onClick={() => setPanel({ create: 'schedule' })}>
              <CalendarPlus />
              预约会议
            </button>
            <button onClick={() => setPanel({ create: 'import' })}>
              <FileUp />
              导入记录
            </button>
          </div>
        </div>
      </div>
      <div className="columns">
        <section className="card recents">
          <div className="row">
            <h2>近期会议</h2>
            <button className="text" onClick={() => go('meetings')}>
              查看全部 <ChevronRight />
            </button>
          </div>
          <div className="tabs">
            {['全部', '待审核', '已发布'].map((x) => (
              <button key={x} className={tab === x ? 'on' : ''} onClick={() => setTab(x)}>
                {x}
                {x === '待审核' && <span>{reviews.length}</span>}
              </button>
            ))}
          </div>
          {(() => {
            const list =
              tab === '全部'
                ? recent
                : tab === '待审核'
                  ? reviews
                  : recent.filter((m) => m.status === 'published')
            return list.length ? (
              list.slice(0, 7).map((m) => <MeetingRow m={m} key={m.id} />)
            ) : (
              <Empty>
                {tab === '待审核'
                  ? '没有待审核的纪要'
                  : tab === '已发布'
                    ? '还没有发布的纪要'
                    : '发起第一场会议，或导入已有的会议记录'}
              </Empty>
            )
          })()}
        </section>
        <div className="stack">
          <Calendar />
          <section className="card">
            <div className="row">
              <h2>
                我的待办 <small>{pending.length}</small>
              </h2>
              <button className="text" onClick={() => go('tasks')}>
                全部任务 <ChevronRight />
              </button>
            </div>
            {pending.length > 0 && (
              <div className="taskQuick">
                <button className="text" onClick={() => go('tasks/pendingMine')}>
                  查看我的待办
                </button>
                {pending.some(overdue) && (
                  <button className="text warn" onClick={() => go('tasks/lateMine')}>
                    {pending.filter(overdue).length} 项逾期
                  </button>
                )}
              </div>
            )}
            {pending.length ? (
              pending.slice(0, 4).map((t) => <TaskRow short t={t} key={t.id} />)
            ) : (
              <Empty>待办已清空</Empty>
            )}
          </section>
        </div>
      </div>
    </>
  )
}
import { IssuePanel } from './Issues'
import ProjectReports from './ProjectReports'
import MonthlyStats from './MonthlyStats'
import { ChartNoAxesCombined } from 'lucide-react'
export function Library({ project = '', search = '', base, view }) {
  const { meetings, users, setPanel } = useApp()
  const [q, setQ] = useState(search),
    [filter, setFilter] = useState({ project_id: project, person: '', from: '', to: '' }),
    [status, setStatus] = useState(''),
    [found, setFound] = useState(null)
  const [retry, setRetry] = useState(0)
  const term = q.trim()
  const invalid = filter.from && filter.to && filter.from > filter.to
  const stamp = JSON.stringify(meetings.map((m) => [m.id, m.updated, m.rev, m.status]))
  const key = JSON.stringify([term, stamp, retry])
  const result = found?.key === key ? found : null
  const waiting = !!term && !result && !invalid
  useEffect(() => {
    if (!term || invalid) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const rows = await api('meetings?' + new URLSearchParams({ q: term }), undefined, {
          signal: controller.signal,
        })
        if (!controller.signal.aborted) setFound({ key, ids: new Set(rows.map((m) => m.id)) })
      } catch (e) {
        if (!controller.signal.aborted) setFound({ key, error: e.message })
      }
    }, 240)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [key, term, invalid])
  const bind = (k) => ({
    value: filter[k],
    onChange: (e) => setFilter({ ...filter, [k]: e.target.value }),
  })
  const rows = meetings.filter(
    (m) =>
      (!term || result?.ids?.has(m.id)) &&
      (!status || m.status === status) &&
      (!filter.project_id || m.project_id === filter.project_id) &&
      (!filter.person || m.host === filter.person || m.participants.includes(filter.person)) &&
      (!filter.from || day(m.start) >= filter.from) &&
      (!filter.to || day(m.start) <= filter.to),
  )
  const reset = () => {
    setFilter({ project_id: project, person: '', from: '', to: '' })
    setStatus('')
    setQ('')
    setFound(null)
  }
  if (project && view === 'reports') {
    return (
      <ProjectReports project={project} back={() => go(base)} monthly={() => go(base + '/monthly-reports')} />
    )
  }
  if (view === 'monthly' || view === 'monthly-reports') {
    return (
      <MonthlyStats
        project={project}
        route={base + '/' + view}
        back={() => go(view === 'monthly-reports' ? base + '/reports' : base)}
      />
    )
  }
  return (
    <section className="card">
      <div className="row reportLibraryTitle">
        <h2>
          {project || '会议记录'}{' '}
          <small aria-live="polite">
            {waiting ? '检索中…' : invalid || result?.error ? '' : rows.length + ' 场'}
          </small>
        </h2>
        <div className="inline">
          <button onClick={() => go(base + '/monthly')}>
            <BarChart3 />
            月度投入统计
          </button>
          {project && (
            <button onClick={() => go(base + '/reports')}>
              <ChartNoAxesCombined />
              项目报告
            </button>
          )}
          <button className="primary" onClick={() => setPanel({ create: 'schedule', project })}>
            <Plus />
            新建会议
          </button>
        </div>
      </div>
      {project && <IssuePanel project={project} />}
      <div className={project ? 'filters projectFilters' : 'filters'}>
        <input
          type="search"
          id="librarySearch"
          autoFocus={location.hash === '#/search/'}
          aria-label="搜索会议、决策、任务或原文"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索会议、决策、任务或原文"
        />
        {!project && (
          <select aria-label="选择项目" {...bind('project_id')}>
            <option value="">所有项目</option>
            {[...new Set(meetings.map((m) => m.project_id))].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        )}
        <select aria-label="选择参会人" {...bind('person')}>
          <option value="">所有参会人</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
        <select aria-label="会议状态" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">所有状态</option>
          {['scheduled', 'live', 'processing', 'review', 'published', 'failed', 'cancelled'].map((k) => (
            <option value={k} key={k}>
              {stateNames[k]}
            </option>
          ))}
        </select>
        <div className="filterDates">
          <input type="date" aria-label="起始日期" {...bind('from')} />
          <small>至</small>
          <input type="date" aria-label="截止日期" {...bind('to')} />
        </div>
      </div>
      {(term || status || filter.project_id !== project || filter.person || filter.from || filter.to) && (
        <button className="text" onClick={reset}>
          重置筛选
        </button>
      )}
      {invalid ? (
        <p className="warn" role="alert">
          截止日期不能早于起始日期
        </p>
      ) : waiting ? (
        <Empty>正在搜索会议与原文…</Empty>
      ) : term && result?.error ? (
        <p role="alert">
          {result.error} <button onClick={() => setRetry((n) => n + 1)}>重试搜索</button>
        </p>
      ) : rows.length ? (
        rows.map((m) => <MeetingRow key={m.id} m={m} />)
      ) : (
        <Empty>没有匹配的会议</Empty>
      )}
    </section>
  )
}
export function Tasks({ initial }) {
  const { tasks, users, uid, taskChanges = [], user, run, busy, setPanel } = useApp()
  const [filter, setFilter] = useState(['pendingMine', 'lateMine'].includes(initial) ? initial : 'all'),
    [project, setProject] = useState(''),
    [person, setPerson] = useState(''),
    [q, setQ] = useState(''),
    [changeTab, setChangeTab] = useState('pending'),
    [allChanges, setAllChanges] = useState(null),
    [inlineAction, setInlineAction] = useState(null),
    [inlineReason, setInlineReason] = useState('')
  const loadChanges = async (mode = changeTab) => {
    if (mode !== 'all') return
    try {
      setAllChanges(await api('task-changes'))
    } catch {}
  }
  useEffect(() => {
    if (changeTab === 'all') void loadChanges('all')
  }, [changeTab, taskChanges.length])
  const shownChanges = changeTab === 'all' ? allChanges || taskChanges : taskChanges
  const options = {
    all: '全部任务',
    mine: '我的任务',
    pendingMine: '我的待办',
    lateMine: '我的逾期',
    overdue: '已逾期',
    blocked: '已阻塞',
    done: '已完成',
    cancelled: '已取消',
  }
  const shown = tasks
    .filter(
      (t) =>
        (!person || t.owner === person) &&
        (!project || t.project_id === project) &&
        [t.title, t.project_id].join(' ').toLowerCase().includes(q.trim().toLowerCase()) &&
        (filter === 'all' ||
          (filter === 'mine' && t.owner === uid) ||
          (filter === 'pendingMine' && t.owner === uid && !['done', 'cancelled'].includes(t.status)) ||
          (filter === 'lateMine' && t.owner === uid && overdue(t)) ||
          (filter === 'overdue' && overdue(t)) ||
          t.status === filter),
    )
    .sort(
      (a, b) =>
        Number(['done', 'cancelled'].includes(a.status)) - Number(['done', 'cancelled'].includes(b.status)) ||
        a.due.localeCompare(b.due),
    )
  return (
    <>
      {(taskChanges.length > 0 || changeTab === 'all') && (
        <section className="card taskChangePanel">
          <div className="row">
            <h2>
              任务变更审批 <small>{taskChanges.filter((p) => p.canApprove).length} 项待我处理</small>
            </h2>
            <div className="inline">
              <button
                className={changeTab === 'pending' ? 'on' : 'text'}
                onClick={() => setChangeTab('pending')}
              >
                待处理
              </button>
              <button
                className={changeTab === 'all' ? 'on' : 'text'}
                onClick={() => setChangeTab('all')}
              >
                全部记录
              </button>
            </div>
          </div>
          {shownChanges.length ? (
            shownChanges.map((p) => (
              <div className="line taskChangeRow" key={p.id}>
                <div className="grow">
                  <b>
                    {p.action === 'cancel' ? '建议取消' : p.action === 'reopen' ? '建议重开' : '建议更正'} ·{' '}
                    {p.after.title}
                  </b>
                  <small>
                    {p.before.owner && user(p.before.owner).name} · {p.before.due || '未设截止日'}
                    {' → '}
                    {p.after.owner && user(p.after.owner).name} · {p.after.due || '未设截止日'}
                  </small>
                  <small>
                    {p.reason || '未填写原因'}
                    {p.decisionReason ? ' · 审批意见：' + p.decisionReason : ''}
                  </small>
                  {inlineAction?.id === p.id && (
                    <div className="inlineReasonBox">
                      <input
                        maxLength={600}
                        value={inlineReason}
                        placeholder={inlineAction.mode === 'reject' ? '请填写驳回原因' : '请填写重新打开原因'}
                        onChange={(e) => setInlineReason(e.target.value)}
                      />
                      <button
                        className="primary"
                        disabled={busy || !inlineReason.trim()}
                        onClick={() =>
                          run(async () => {
                            await api('task-changes/' + p.id + '/' + inlineAction.mode, {
                              reason: inlineReason.trim(),
                            })
                            setInlineAction(null)
                            setInlineReason('')
                            await loadChanges()
                          })
                        }
                      >
                        确认
                      </button>
                      <button className="text" onClick={() => setInlineAction(null)}>
                        取消
                      </button>
                    </div>
                  )}
                </div>
                <div className="inline">
                  <button className="text" onClick={() => setPanel({ task: p.taskId })}>
                    查看任务
                  </button>
                  {p.canApprove ? (
                    <>
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await api('task-changes/' + p.id + '/approve', {})
                            await loadChanges()
                          })
                        }
                      >
                        批准并生效
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => {
                          setInlineAction({ id: p.id, mode: 'reject' })
                          setInlineReason('')
                        }}
                      >
                        驳回
                      </button>
                    </>
                  ) : p.canReopen ? (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setInlineAction({ id: p.id, mode: 'reopen' })
                        setInlineReason('')
                      }}
                    >
                      重新打开
                    </button>
                  ) : (
                    <span className="muted">
                      {p.status === 'pending' ? '等待原分派人确认' : p.status === 'applied' ? '已生效' : '已驳回'}
                    </span>
                  )}
                </div>
              </div>
            ))
          ) : (
            <Empty>暂无变更记录</Empty>
          )}
        </section>
      )}
      <section className="card">
      <div className="row">
        <h2>
          任务跟进 <small>{shown.length} 项</small>
        </h2>
        <div className="inline taskFilters">
          <input
            type="search"
            placeholder="搜索任务或项目"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select aria-label="任务项目" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">所有项目</option>
            {[...new Set(tasks.map((t) => t.project_id))].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <select aria-label="任务负责人" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">所有负责人</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="tabs">
        {Object.entries(options).map(([k, v]) => (
          <button className={filter === k ? 'on' : ''} onClick={() => setFilter(k)} key={k}>
            {v}
          </button>
        ))}
      </div>
      {(q || person || project || filter !== 'all') && (
        <button
          className="text"
          onClick={() => {
            setQ('')
            setPerson('')
            setProject('')
            setFilter('all')
          }}
        >
          重置筛选
        </button>
      )}
      {shown.length ? shown.map((t) => <TaskRow key={t.id} t={t} />) : <Empty>没有匹配的任务</Empty>}
      </section>
    </>
  )
}
