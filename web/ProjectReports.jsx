import React, { useState, useEffect } from 'react'
import {
  ArrowLeft,
  Archive,
  ChevronLeft,
  ChevronRight,
  Download,
  ArrowUpRight,
  CalendarDays,
  Clock3,
  ListChecks,
  MessagesSquare,
  BarChart3,
} from 'lucide-react'
import { api, day, fmt, stateNames, useApp, Empty } from './common'
import './reports.css'

const labels = { week: '周报', month: '月报', quarter: '季报' }
const ratio = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '—')
const hours = (ms) => (ms == null ? '—' : ms > 0 && ms < 36000 ? '<0.01' : String(+(ms / 3600000).toFixed(2)))
const range = (s) => s.from + ' 至 ' + s.to
const shift = (s, n) => day(Date.parse(s) + n * 86400000)
const link = (r, i) => '#/meeting/' + encodeURIComponent(r.mid) + (i ? '/' + encodeURIComponent(i.id) : '')
const itemLabel = (i) =>
  i.kind === 'task'
    ? i.status
      ? stateNames[i.status] + (i.late ? ' · 逾期' : '')
      : '任务状态不可见'
    : i.kind === 'decision'
      ? i.signed
        ? '已签认'
        : '待签认'
      : i.closed
        ? '已关闭'
        : '跟踪中 · ' + i.meetings + ' 场'
const full = (s) => s?.total
function tips(section) {
  const s = section.total,
    result = []
  if (s.recurring) result.push(s.recurring + ' 条未关闭问题涉及多场会议，建议核对后续进展和责任人。')
  if (s.late) result.push(s.late + ' 项任务已逾期，建议核对阻塞原因和新的交付日期。')
  if (s.pending) result.push(s.pending + ' 条决策仍待签认，暂不计入已签认决策。')
  if (s.incomplete) result.push(s.incomplete + ' 场出席记录不完整，人时仅计入可核实区间。')
  if (!result.length && section.rows.length)
    result.push('本期未发现待签认决策、逾期任务或多次讨论仍未关闭的问题。')
  return result
}
function measures(s) {
  return [
    ['召开会议', s.count + ' 场'],
    ['累计时长', hours(s.duration) + ' 小时'],
    ['平均时长', hours(s.avgDuration) + ' 小时'],
    ['内部参会', (s.people ?? '—') + ' 人次'],
    ['平均参会', s.avgPeople == null ? '—' : +s.avgPeople.toFixed(2) + ' 人'],
    ['在线投入', hours(s.personMs) + ' 人时'],
    ['人时覆盖', s.covered + ' / ' + (s.count + s.carried) + ' 场'],
    ['已签认决策', s.decisions + ' 条'],
    ['待签认', s.pending + ' 条'],
    ['任务完成', s.done + ' / ' + s.tasks + ' · ' + ratio(s.done, s.tasks)],
    ['问题关闭', s.closed + ' / ' + s.questions + ' · ' + ratio(s.closed, s.questions)],
  ]
}
function exportText(report, type) {
  const lines = [
    '# ' + report.project + ' · ' + labels[report.period],
    range(report.current) + ' · ' + (type || '全部类型'),
    '生成于 ' + day(report.asOf) + ' ' + fmt(report.asOf).slice(-5) + '（北京时间）',
    notes,
  ]
  for (const [label, section] of [
    ['本期', report.current],
    ['上期', report.prior],
  ]) {
    lines.push('', '## ' + label + ' · ' + range(section))
    const s = section.total
    if (!s || !section.rows.length) {
      lines.push('该周期没有可统计的会议')
      continue
    }
    lines.push(
      ...measures(s).map(([k, v]) => k + '　' + v),
      '出席记录不完整 ' + s.incomplete + ' 场。',
      '取消任务 ' + s.cancelled + ' 项，状态不可见 ' + s.unavailable + ' 项。',
      ...tips(section),
    )
    for (const r of section.rows) {
      lines.push(
        '',
        day(r.begin) + ' · ' + r.title + ' · ' + r.category + (r.starts ? '' : ' · 跨期延续'),
        hours(r.duration) +
          ' 小时 · ' +
          (r.missing || hours(r.ms) + ' 人时') +
          (r.incomplete ? ' · 记录不完整' : ''),
        new URL(link(r), location.href).href,
      )
      if (r.people != null) lines.push('内部参会 ' + r.people + ' 人')
      if (r.purpose) lines.push('会议目的　' + r.purpose)
      if (r.cadence)
        lines.push(
          r.cadence.label,
          ...r.cadence.prior.map((v) => day(v.begin) + ' ' + new URL(link(v), location.href).href),
        )
      for (const i of r.items)
        lines.push('  ' + itemLabel(i) + ' · ' + i.title, new URL(link(r, i), location.href).href)
    }
  }
  const a = document.createElement('a')
  a.download = 'AMeet-' + labels[report.period] + '-' + report.current.from + '.txt'
  a.href = URL.createObjectURL(
    new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/plain;charset=utf-8' }),
  )
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}
const notes =
  '仅统计本人可见的已发布会议，按北京时间开始日归期，跨期累计时长和人时分摊。平均时长和平均参会人数仅按本期开始且各自有记录的完整场次计算。人时仅覆盖本人创建且有出席记录的会议，按账号合并重叠连接，排除访客和机器人。导入记录不补算时长。周期提示取同类同名会议连续三次的间隔。任务按首次派发会议归属，取消和当前状态不可见的任务不计入完成率。问题按原会议条目统计，重开视为未关闭。两期状态均截至生成时，未提供成本标准，不计算金额。'
function Metric({ label, value, detail, icon: Icon }) {
  return (
    <div className="reportMetric">
      <span>
        <Icon size={16} />
        {label}
      </span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  )
}
function filtered(section, type) {
  if (!type) return section
  const rows = section.rows.filter((r) => r.category === type)
  return { ...section, rows, total: section.categories[type] }
}
function SourceList({ section, report, update }) {
  const { busy } = useApp()
  return section.rows.map((r) => (
    <div className="reportSource" key={r.mid}>
      <div className="reportLine">
        <a href={link(r)} target="_blank" rel="noreferrer">
          {r.title}
          <ArrowUpRight size={14} />
        </a>
        {r.rev != null ? (
          <select
            aria-label={'会议分类 · ' + r.title}
            disabled={busy}
            value={r.category}
            onChange={(e) => update(r, e.target.value || null)}
          >
            {r.manual && <option value="">恢复自动分类</option>}
            {report.categories.map((c) => (
              <option key={c} value={c}>
                {c}
                {r.category === c ? (r.manual ? ' · 已修正' : ' · 自动') : ''}
              </option>
            ))}
          </select>
        ) : (
          <small>{r.category}</small>
        )}
      </div>
      <small>
        {day(r.begin)}
        {!r.starts ? ' · 跨期延续' : ''}
        {r.duration != null ? ' · ' + hours(r.duration) + ' 小时' : ''} · {r.missing || hours(r.ms) + ' 人时'}
        {r.people != null ? ' · ' + r.people + ' 人' : ''}
        {r.incomplete ? ' · 记录不完整' : ''}
      </small>
      {r.purpose && (
        <a className="reportItem" href={link(r, { id: r.purposeId })} target="_blank" rel="noreferrer">
          <span>会议目的</span>
          {r.purpose}
        </a>
      )}
      {r.cadence && (
        <small>
          {r.cadence.label} · 此前两场{' '}
          {r.cadence.prior.map((v) => (
            <a href={link(v)} target="_blank" rel="noreferrer" key={v.mid}>
              {' '}
              {day(v.begin)}{' '}
            </a>
          ))}
        </small>
      )}
      {r.items.map((i) => (
        <a className="reportItem" key={i.id} href={link(r, i)} target="_blank" rel="noreferrer">
          <span className={i.late ? 'warn' : ''}>{itemLabel(i)}</span>
          {i.title}
        </a>
      ))}
    </div>
  ))
}

export default function ProjectReports({ project, back, monthly }) {
  const { run, toast, busy, meetings, tasks, uid } = useApp()
  const [period, setPeriod] = useState('month'),
    [date, setDate] = useState(day()),
    [snapshot, setSnapshot] = useState('')
  const [type, filter] = useState(''),
    [prior, showPrior] = useState(false),
    [serial, reload] = useState(0)
  const [result, setResult] = useState()
  const path = 'reports?' + new URLSearchParams({ project, period, date, ...(snapshot ? { snapshot } : {}) })
  const scope = JSON.stringify([uid, path, serial])
  const { report, error } = result?.scope === scope ? result : {}
  useEffect(() => {
    const c = new AbortController()
    api(path, undefined, { signal: c.signal })
      .then((report) => {
        if (!c.signal.aborted) setResult({ scope, report })
      })
      .catch((e) => {
        if (!c.signal.aborted) setResult({ scope, error: e.message })
      })
    return () => c.abort()
  }, [path, scope, meetings, tasks])
  const reset = () => {
    filter('')
    showPrior(false)
  }
  const jump = (d) => {
    setSnapshot('')
    setDate(d)
    reset()
  }
  const save = () =>
    run(async () => {
      const v = await api('reports/archive', { project, period, date })
      setSnapshot(v.id)
      reset()
      toast('已归档全部会议类型，仅自己可见')
    })
  const sub = report?.subscriptions.find((x) => x.period === period)
  const toggle = () =>
    run(async () => {
      await api('reports/subscribe', { project, period, enabled: !sub })
      reload((n) => n + 1)
      toast(sub ? '已关闭自动归档' : '周期结束后自动归档到个人历史')
    })
  const update = (r, category) =>
    run(async () => {
      await api('meetings/' + r.mid + '/category', { category, rev: r.rev })
      filter('')
      reload((n) => n + 1)
      toast('会议分类已更新')
    })
  const current = report && filtered(report.current, type),
    previous = report && filtered(report.prior, type)
  const s = full(current),
    p = full(previous)
  const view = prior ? previous : current
  const metrics = s && current.rows.length ? measures(s) : null
  const priorMetrics = p && previous.rows.length ? measures(p) : null
  const types =
    report?.categories.filter((c) => report.current.categories[c] || report.prior.categories[c]) || []
  const largest = report
    ? Math.max(
        1,
        ...types.flatMap((c) => [
          report.current.categories[c]?.count || 0,
          report.prior.categories[c]?.count || 0,
        ]),
      )
    : 1
  return (
    <div className="reports">
      <div className="reportLine">
        <div className="inline">
          <button className="icon" aria-label="返回项目会议" onClick={back}>
            <ArrowLeft />
          </button>
          <h1>项目报告</h1>
          <span className="muted">{project}</span>
        </div>
        <div className="inline">
          <button onClick={monthly}>
            <BarChart3 />
            月度投入统计
          </button>
          <button
            disabled={!report || busy}
            onClick={() => exportText({ ...report, current, prior: previous }, type)}
          >
            <Download />
            导出报告
          </button>
          {!snapshot && (
            <button className="primary" disabled={busy || !report?.current.rows.length} onClick={save}>
              <Archive />
              归档本期
            </button>
          )}
        </div>
      </div>
      <section className="card reportControls">
        <div className="reportLine">
          <div className="reportTabs">
            {Object.entries(labels).map(([code, label]) => (
              <button
                key={code}
                aria-pressed={period === code}
                onClick={() => {
                  setPeriod(code)
                  jump(report?.snapshot ? report.current.from : date)
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="inline reportDates">
            <button
              className="icon"
              aria-label="上一期"
              disabled={!report || report.current.from <= '2000-01-01'}
              onClick={() => jump(shift(report.current.from, -1))}
            >
              <ChevronLeft />
            </button>
            <input
              aria-label="选择周期内日期"
              type="date"
              value={report?.snapshot ? report.current.from : date}
              max={day()}
              min="2000-01-01"
              onChange={(e) => {
                if (e.target.value && e.target.validity.valid) jump(e.target.value)
              }}
            />
            <button
              className="icon"
              aria-label="下一期"
              disabled={!report || report.current.to >= day()}
              onClick={() => jump(shift(report.current.to, 1))}
            >
              <ChevronRight />
            </button>
            <button className="text" onClick={() => jump(day())}>
              本期
            </button>
          </div>
          <select
            aria-label="历史报告"
            disabled={!report || busy}
            value={snapshot}
            onChange={(e) => {
              const selected = report.history.find((h) => h.id === e.target.value)
              setDate(selected?.start || report.current.from)
              setSnapshot(e.target.value)
              reset()
            }}
          >
            <option value="">实时统计 · 历史报告</option>
            {report?.history.map((h) => (
              <option key={h.id} value={h.id}>
                {h.start} · {h.auto ? '自动' : '手动'} · {fmt(h.at)}
              </option>
            ))}
          </select>
        </div>
        {report && (
          <div className="reportLine">
            <small>
              {range(current)}　{snapshot ? '已归档' : '实时统计'} · {day(report.asOf)}{' '}
              {fmt(report.asOf).slice(-5)}
              {day(report.asOf) <= current.to ? ' · 周期未结束' : ''}
            </small>
            <label>
              <input type="checkbox" checked={!!sub} disabled={busy} onChange={toggle} />
              自动归档个人{labels[period]}
              {sub ? ' · 下次 ' + sub.next_day : ''}
            </label>
          </div>
        )}
      </section>
      {error ? (
        <section className="card">
          <Empty>{error}</Empty>
          <button
            onClick={() => {
              jump(day())
              reload((n) => n + 1)
            }}
          >
            返回本期
          </button>
        </section>
      ) : !report ? (
        <section className="card">正在计算报告…</section>
      ) : (
        <>
          <div className="reportLine">
            <h2>
              {type || '全部会议'} · {labels[period]}
            </h2>
            <select aria-label="按类型分析" value={type} onChange={(e) => filter(e.target.value)}>
              <option value="">全部类型</option>
              {types.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          {s && current.rows.length > 0 ? (
            <div className="reportMetrics">
              <Metric
                icon={CalendarDays}
                label="召开会议"
                value={s.count + ' 场'}
                detail={s.timed + ' 场有实际时长' + (s.carried ? ' · 跨期延续 ' + s.carried + ' 场' : '')}
              />
              <Metric
                icon={Clock3}
                label="内部在线投入"
                value={s.personMs == null ? '暂无数据' : hours(s.personMs) + ' 人时'}
                detail={
                  '覆盖 ' +
                  s.covered +
                  ' / ' +
                  current.rows.length +
                  ' 场' +
                  (s.incomplete ? ' · 含缺失记录' : '')
                }
              />
              <Metric
                icon={ListChecks}
                label="任务完成率"
                value={ratio(s.done, s.tasks)}
                detail={s.done + ' 项完成 / ' + s.tasks + ' 项有效任务'}
              />
              <Metric
                icon={MessagesSquare}
                label="问题关闭率"
                value={ratio(s.closed, s.questions)}
                detail={s.closed + ' 条关闭 / ' + s.questions + ' 条问题'}
              />
            </div>
          ) : (
            <section className="card">
              <Empty>本期没有可统计的会议</Empty>
            </section>
          )}
          <div className="reportGrid">
            <section className="card">
              <h2>会议类型分布</h2>
              <div className="reportKey">
                <span>本期</span>
                <span>上期</span>
                <small>按场次 · 点击筛选</small>
              </div>
              {types.map((c) => {
                const a = report.current.categories[c]?.count || 0,
                  b = report.prior.categories[c]?.count || 0
                return (
                  <button
                    key={c}
                    className="reportBar"
                    aria-pressed={c === type}
                    onClick={() => filter(c === type ? '' : c)}
                  >
                    <span>{c}</span>
                    <div>
                      <i style={{ width: (100 * a) / largest + '%' }} />
                      <i style={{ width: (100 * b) / largest + '%' }} />
                    </div>
                    <b>
                      {a} / {b}
                    </b>
                  </button>
                )
              })}
              {!types.length && <Empty>两期均无会议</Empty>}
              {s && current.rows.length > 0 && (
                <div className="reportTips">
                  <strong>跟进提示</strong>
                  {tips(current).map((t) => (
                    <p key={t}>{t}</p>
                  ))}
                </div>
              )}
            </section>
            <section className="card">
              <h2>周期对比</h2>
              <small>上期 {range(previous)}</small>
              <table>
                <thead>
                  <tr>
                    <th>指标</th>
                    <th>本期</th>
                    <th>上期</th>
                  </tr>
                </thead>
                <tbody>
                  {measures(report.current.total).map(([k], i) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td>{metrics?.[i][1] ?? '—'}</td>
                      <td>{priorMetrics?.[i][1] ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <small>— 表示没有可用记录或分母为零</small>
            </section>
          </div>
          <section className="card">
            <div className="reportLine">
              <h2>
                数据来源 <small>{view.rows.length} 场</small>
              </h2>
              <div className="reportTabs">
                <button aria-pressed={!prior} onClick={() => showPrior(false)}>
                  本期来源
                </button>
                <button aria-pressed={prior} onClick={() => showPrior(true)}>
                  上期来源
                </button>
              </div>
            </div>
            <small>
              {range(view)}
              {view.total
                ? ' · 取消任务 ' + view.total.cancelled + ' 项 · 状态不可见 ' + view.total.unavailable + ' 项'
                : ''}
            </small>
            <SourceList report={report} section={view} update={update} />
            {!view.rows.length && <Empty>暂无来源</Empty>}
            <p className="reportNotes">{notes}</p>
          </section>
        </>
      )}
    </div>
  )
}
