import React, { useState, useEffect } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Hourglass,
  Users,
} from 'lucide-react'
import { api, day, fmt, useApp, Empty } from './common'
import './reports.css'

const STORAGE_KEY = 'f405:monthlyStats:view'
const hours = (ms) =>
  ms == null ? '—' : ms > 0 && ms < 36000 ? '<0.01' : String(+(ms / 3600000).toFixed(2))
const reasonLabels = {
  missing_duration: '缺少实际起止时间',
  missing_attendance: '缺少已认证参会事实',
  shared_device: '共用设备待核实（未展开为多人）',
  unverified_role: '角色/声源关联未核实',
  duplicate_import: '重复导入（不重复统计）',
}
const sourceLabels = {
  attendance_sessions: '实际连接记录',
  speaker_review: '声源核实（只读）',
  manual: '人工补录/排除',
}
const shiftMonth = (m, n) => {
  const [y, mm] = m.split('-').map(Number)
  const d = new Date(Date.UTC(y, mm - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}
const savedView = (key) => {
  try {
    return JSON.parse(sessionStorage.getItem(key) || '{}') || {}
  } catch {
    return {}
  }
}
function StatRow({ r, user, open, toggle, route }) {
  const start = r.actualStartMs ? fmt(r.actualStartMs) : '—'
  const end = r.actualEndMs ? fmt(r.actualEndMs) : '—'
  return (
    <div className={'monthlyRow ' + (r.status === 'pending' ? 'pending' : '')}>
      <button className="monthlyRowHead" aria-expanded={open} onClick={toggle}>
        <span className="grow">
          <b>{r.title}</b>
          <small>
            {r.project_id} · {start} 至 {end}（北京时间）
            {r.carriedOver ? ' · 跨月延续' : ''}
          </small>
        </span>
        <span className="monthlyRowStats">
          <em>{r.status === 'verified' ? '已认证' : '待核实'}</em>
          <small>
            {hours(r.sliceDurationMs)} 小时 · {r.verifiedAttendeeCount} 人已认证 · {hours(r.personMs)} 人时
          </small>
        </span>
      </button>
      {!!r.reasons.length && (
        <div className="monthlyReasons">
          {r.reasons.map((reason) => (
            <span className="monthlyTag warn" key={reason}>
              {reasonLabels[reason] || reason}
            </span>
          ))}
        </div>
      )}
      {open && (
        <div className="monthlyEvidence">
          <div className="monthlyEvidenceGrid">
            <div>
              <b>单场时间与口径切片</b>
              <small>
                实际开始：{start}
                <br />
                实际结束：{end}
                <br />
                当月切片时长：{hours(r.sliceDurationMs)} 小时
                <br />
                当月实际人次：{r.participantVisits} 人次 · 当月人时：{hours(r.personMs)} 人时
                {r.carriedOver ? '（跨月延续，不重复计场次与人次）' : ''}
              </small>
            </div>
            <div>
              <b>已核实出席人员（{r.verifiedFacts.length}）</b>
              {r.verifiedFacts.length ? (
                <ul>
                  {r.verifiedFacts.map((f) => (
                    <li key={f.uid}>
                      {user(f.uid).name} · {sourceLabels[f.source] || f.source}
                      {f.by ? ` · ${user(f.by).name}` : ''}
                      {f.at != null ? `（${fmt(f.at)}）` : ''}
                      {f.reason ? ` · 原因：${f.reason}` : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <small>暂无已认证参会事实</small>
              )}
            </div>
          </div>
          {!!r.excludedFacts.length && (
            <div className="monthlyPendingFacts">
              <b>已排除人员</b>
              <ul>
                {r.excludedFacts.map((f) => (
                  <li key={f.uid}>
                    {user(f.uid).name} · {user(f.by).name}（{fmt(f.at)}） · {f.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!!r.pendingFacts.length && (
            <div className="monthlyPendingFacts">
              <b>待核实事实（未计入已认证总计）</b>
              <ul>
                {r.pendingFacts.map((f, i) => (
                  <li key={(f.subjectId || f.roleId || f.trackId || 'fact') + i}>
                    {f.kind === 'shared_device' ? '共用设备' : '未核实角色'}
                    {f.subjectId ? ` · ${f.subjectId}` : ''}
                    {f.trackId ? ` · 音轨 ${f.trackId}` : ''}
                    {f.label ? ` · ${f.label}` : ''}
                    {f.candidateUids?.length
                      ? ` · 候选：${f.candidateUids.map((u) => user(u).name).join('、')}`
                      : ''}
                    <br />
                    <small>{f.reason}</small>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <small className="monthlyExtra">
            访客连接 {r.guestConnections} 次
            {r.incompleteSessions ? ` · 不完整连接 ${r.incompleteSessions} 条` : ''}
            {r.importDigest ? ' · 含导入内容摘要' : ''}
          </small>
          <a className="monthlyLink" href={r.link + '/' + encodeURIComponent(route)}>
            查看会议详情 <ArrowUpRight size={14} />
          </a>
        </div>
      )}
    </div>
  )
}

export default function MonthlyStats({ project = '', back, route }) {
  const { meetings, user, uid } = useApp()
  const storageKey = JSON.stringify([STORAGE_KEY, uid, project])
  const [saved] = useState(() => savedView(storageKey))
  const [month, setMonth] = useState(
    /^\d{4}-(0[1-9]|1[0-2])$/.test(saved.month) ? saved.month : day().slice(0, 7),
  )
  const [selectedProject, setSelectedProject] = useState(
    typeof saved.project === 'string' ? saved.project : project,
  )
  const [status, setStatus] = useState(
    ['all', 'verified', 'pending'].includes(saved.status) ? saved.status : 'all',
  )
  const [expanded, setExpanded] = useState('')
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ month, project: selectedProject, status }))
    } catch {}
  }, [month, selectedProject, status, storageKey])

  const params = new URLSearchParams({ month, ...(selectedProject ? { project: selectedProject } : {}) })
  const path = 'stats/monthly/details?' + params
  useEffect(() => {
    const controller = new AbortController()
    setData(null)
    setError('')
    api(path, undefined, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result)
          setError('')
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [path, meetings])

  const projects = [
    ...new Set([...meetings.map((m) => m.project_id), selectedProject].filter(Boolean)),
  ].sort()
  const verified = data?.verified
  const pending = data?.pending
  const shownRows = data?.rows.filter((row) => status === 'all' || row.status === status) || []
  const metric = (key, label, value, detail, Icon, filterStatus) => (
    <button
      className="reportMetric monthlyMetric"
      aria-pressed={expanded === key}
      onClick={() => {
        setExpanded(expanded === key ? '' : key)
        setStatus(filterStatus)
      }}
    >
      <span>
        <Icon size={16} />
        {label}
      </span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </button>
  )
  return (
    <div className="reports monthlyStats">
      <div className="reportLine">
        <div className="inline">
          {back && (
            <button className="icon" aria-label="返回" onClick={back}>
              <ArrowLeft />
            </button>
          )}
          <h1>月度投入统计</h1>
        </div>
        <small className="monthlyBadges">
          <span>企业时区：{data?.timezone || 'Asia/Shanghai'} (UTC+8)</span>
          <span>统计口径版本：{data?.policyVersion || 'f405.v1'}</span>
        </small>
      </div>
      <section className="card reportControls">
        <div className="reportLine">
          <div className="inline reportDates">
            <button className="icon" aria-label="上一个月" onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft />
            </button>
            <input
              aria-label="选择月份"
              type="month"
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
            />
            <button
              className="icon"
              aria-label="下一个月"
              disabled={month >= day().slice(0, 7)}
              onClick={() => setMonth(shiftMonth(month, 1))}
            >
              <ChevronRight />
            </button>
            <button className="text" onClick={() => setMonth(day().slice(0, 7))}>
              本月
            </button>
          </div>
          <select
            aria-label="按项目筛选"
            value={selectedProject}
            onChange={(e) => setSelectedProject(e.target.value)}
          >
            <option value="">所有项目</option>
            {projects.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <div className="reportTabs" aria-label="证据状态筛选">
            {[
              ['all', '全部'],
              ['verified', '已认证'],
              ['pending', '待核实'],
            ].map(([k, label]) => (
              <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="reportLine">
          <small>统计本人可见且已结束的真实会议，按北京时间的自然月切分。</small>
        </div>
      </section>
      {error ? (
        <section className="card">
          <Empty>{error}</Empty>
        </section>
      ) : !data ? (
        <section className="card">正在计算月度统计…</section>
      ) : (
        <>
          <section className="card">
            <div className="reportLine">
              <h2>已认证月度总计</h2>
              <small>仅含真实可核实的场次、时长、实际人次与人时 · 点击指标查看对应明细</small>
            </div>
            <div className="reportMetrics monthlyMetrics">
              {metric(
                'meetingCount',
                '已认证场次',
                verified.meetingCount + ' 场',
                verified.carriedCount
                  ? '另有 ' + verified.carriedCount + ' 场跨月延续'
                  : '按当月实际开始计',
                CalendarDays,
                'verified',
              )}
              {metric(
                'durationMs',
                '当月时长',
                hours(verified.durationMs) + ' 小时',
                '按落入当月的实际时长切片',
                Clock3,
                'verified',
              )}
              {metric(
                'participantVisits',
                '实际人次',
                verified.participantVisits + ' 人次',
                '同人同场多端只计 1 人次，跨场累加',
                Users,
                'verified',
              )}
              {metric(
                'personMs',
                '人时',
                hours(verified.personMs) + ' 人时',
                '当月时长切片 × 当场已认证人数',
                Hourglass,
                'verified',
              )}
            </div>
          </section>
          <section className="card monthlyPending">
            <div className="reportLine">
              <h2>待核实 / 缺数说明</h2>
              <small>共 {pending.meetingCount} 场 · 不计入已认证总计</small>
            </div>
            <div className="monthlyReasons">
              {Object.entries(pending.reasons)
                .filter(([, count]) => count > 0)
                .map(([reason, count]) => (
                  <span className="monthlyTag warn" key={reason}>
                    {reasonLabels[reason] || reason} · {count} 场
                  </span>
                ))}
              {!pending.meetingCount && <span className="monthlyTag">本月无待核实或缺数会议</span>}
            </div>
            {!!pending.meetingCount && (
              <button className="text" onClick={() => setStatus('pending')}>
                查看待核实明细
              </button>
            )}
          </section>
          <section className="card">
            <div className="reportLine">
              <h2>逐场证据明细</h2>
              <small>
                {status === 'verified' ? '已认证' : status === 'pending' ? '待核实' : '全部'} ·{' '}
                {shownRows.length} 场 · 展开查看起止时间、核实来源与待核原因
              </small>
            </div>
            {shownRows.length ? (
              <div className="monthlyList">
                {shownRows.map((r) => (
                  <StatRow
                    key={r.mid}
                    r={r}
                    user={user}
                    route={route}
                    open={expanded === r.mid}
                    toggle={() => setExpanded(expanded === r.mid ? '' : r.mid)}
                  />
                ))}
              </div>
            ) : (
              <Empty>当前筛选下没有会议</Empty>
            )}
            <p className="reportNotes">
              出席以实际连接、已核实的声源映射和人工核实为依据。共用设备需要单独核实身份。场次与人次计入开始月，时长和人时按月分摊。同一项目的重复导入以最早可见场次为准。
            </p>
          </section>
        </>
      )}
    </div>
  )
}
