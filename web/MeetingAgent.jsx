import React, { useState } from 'react'
import { Sparkles, ArrowUp, ChevronDown, RotateCw, BookOpen, Plus } from 'lucide-react'
import { api, useApp, kinds, stamp, time } from './common'
import './agent.css'

export default function MeetingAgent({ m, onEvidence, onPropose, compact = false }) {
  const { run, busy, user, toast } = useApp()
  const live = m.status === 'live'
  const [open, setOpen] = useState(live)
  const [question, setQuestion] = useState('')
  const [cloud, setCloud] = useState(false)
  const [pending, setPending] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [answer, setAnswer] = useState(null)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState([])
  const [proposals, setProposals] = useState([])
  const selection = JSON.stringify([...selected].sort())
  const proposed = proposals.includes(selection)
  const path = 'meetings/' + m.id + '/agent/'
  const preview = m.preview
  const ready = m.liveAI && m.useAI && !m.aiLocal
  const byId = new Map(m.rows.map((r) => [r.id, r]))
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
  const ask = async (q, remote = false) => {
    if (pending || !q.trim()) return
    setPending(true)
    setAnswer(null)
    setError('')
    setProposals([])
    setSelected([])
    try {
      const data = await api(path + 'ask', { question: q.trim(), cloud: remote })
      setAnswer({ ...data, question: q.trim() })
      setSelected(data.refs.length === 1 ? data.refs : [])
      setQuestion((current) => (current === q ? '' : current))
    } catch (e) {
      setError({ message: e.message, q, remote })
    } finally {
      setPending(false)
    }
  }
  function locate(refs) {
    if (onEvidence) onEvidence(refs)
    else document.getElementById('line-' + refs[0])?.scrollIntoView({ block: 'center' })
  }
  return (
    <section className={'agentBox' + (compact ? ' compact' : '')} aria-label="会议助手">
      <button className="agentHead" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Sparkles />
        <strong>会议助手</strong>
        <span>
          {live && ready
            ? '每 ' + (m.modelPlan?.minutes || 5) + ' 分钟整理'
            : live
              ? '主持人可用'
              : '个人问答'}
        </span>
        <ChevronDown />
      </button>
      {open && (
        <div className="agentContent">
          {live && (
            <div className="agentPreview">
              <div className="agentBar">
                <b>会中速览</b>
                <button
                  className="text"
                  disabled={
                    busy ||
                    refreshing ||
                    preview?.running ||
                    !m.rows.length ||
                    (preview?.pending === 0 && !preview.error)
                  }
                  onClick={refresh}
                >
                  <RotateCw />
                  {refreshing || preview?.running ? '整理中' : '立即整理'}
                </button>
              </div>
              <small>
                {ready ? '云端联合分析' : '本地规则提取'} ·{' '}
                {preview?.updated
                  ? '更新于 ' + time(preview.updated) + '，已处理 ' + preview.through + ' 段'
                  : m.rows.length
                    ? '有 ' + m.rows.length + ' 段记录可整理'
                    : '等待字幕或主持人笔记'}
              </small>
              {!!preview?.pending && !!preview.updated && <small>还有 {preview.pending} 段待整理</small>}
              {preview?.error && <p className="warn">{preview.error}</p>}
              {preview?.analysis && (
                <>
                  <p>{preview.analysis.summary}</p>
                  {preview.analysis.items
                    .filter((i) => i.state !== 'omit')
                    .map((i) => (
                      <button className="agentEntry" key={i.id} onClick={() => locate(i.refs)}>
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
                        <small>查看原文 · {stamp(byId.get(i.refs[0])?.at)}</small>
                      </button>
                    ))}
                </>
              )}
              {m.modelPlan?.audio && m.permissions?.manage && (
                <>
                  {m.audioPaused && <p className="warn">云端转写已暂停，会后将重试未完成的音频。</p>}
                  <button
                    className="text"
                    disabled={busy}
                    onClick={() => {
                      if (confirm('停止发送音频？剩余录音仅在本地转写，需要已安装本地模型。'))
                        run(() => api(path + 'stop-audio', {}))
                    }}
                  >
                    停止云端转写
                  </button>
                </>
              )}
              {m.useAI && !m.aiLocal && m.permissions?.manage && (
                <button
                  className="text"
                  disabled={busy}
                  onClick={() => {
                    if (confirm('停止本场云端问答、定时分析和会后模型整理？已发送的内容无法撤回。'))
                      run(() => api(path + 'stop', {}))
                  }}
                >
                  停止本场模型分析
                </button>
              )}
            </div>
          )}
          <div className="agentChoices">
            {[
              '会议要点',
              '关键数据',
              '有哪些决定',
              '行动项',
              '未决问题',
              '项目未完任务',
              '项目遗留问题',
              '上次会议决定了什么',
              '决策变化',
            ].map((q) => (
              <button key={q} disabled={pending} onClick={() => ask(q)}>
                {q}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              ask(question, !!ready && cloud)
            }}
          >
            <input
              aria-label="向会议助手提问"
              placeholder="输入关键词或问题"
              value={question}
              maxLength={400}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button className="primary" disabled={!question.trim() || pending} aria-label="发送问题">
              <ArrowUp />
            </button>
          </form>
          {ready && (
            <label className="check">
              <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
              将问题和相关原文发给云端模型
            </label>
          )}
          <small>{!ready || !cloud ? '本地查找原文和事项' : '云端只读问答'} · 快捷查询始终在本地执行</small>
          <div aria-live="polite">
            {pending && <p>正在查找依据…</p>}
            {error && (
              <p role="alert" className="warn">
                {error.message}{' '}
                <button
                  type="button"
                  className="text"
                  disabled={pending || (error.remote && !ready)}
                  onClick={() => ask(error.q, error.remote)}
                >
                  {error.remote ? '重试云端提问' : '重试查询'}
                </button>
              </p>
            )}
            {answer && (
              <div className="agentAnswer">
                <div className="agentBar">
                  <b>{answer.tool}</b>
                  <button className="text" onClick={() => setAnswer(null)}>
                    清除
                  </button>
                </div>
                <small>{answer.question}</small>
                <p className="pre">{answer.text}</p>
                {answer.sources?.map((s, n) => (
                  <a
                    key={n}
                    className="crossSource"
                    target="_blank"
                    rel="noreferrer"
                    href={'#/meeting/' + encodeURIComponent(s.mid) + '/' + encodeURIComponent(s.item)}
                  >
                    <BookOpen size={14} />
                    {s.meeting} · {s.title}
                  </a>
                ))}
                {answer.refs.map((id) => {
                  const row = byId.get(id)
                  return (
                    row && (
                      <div className="agentSource" key={id}>
                        {onPropose && (
                          <input
                            type="checkbox"
                            aria-label={'引用 ' + row.text.slice(0, 16)}
                            checked={selected.includes(id)}
                            onChange={(e) =>
                              setSelected(
                                e.target.checked ? [...selected, id] : selected.filter((x) => x !== id),
                              )
                            }
                          />
                        )}
                        <button
                          onClick={() => {
                            if (onPropose && !selected.length) setSelected([id])
                            locate([id])
                          }}
                        >
                          <small>
                            <BookOpen /> {stamp(row.at)} {row.speaker}
                          </small>
                          {row.text.slice(0, 140)}
                          {row.text.length > 140 ? '…' : ''}
                        </button>
                      </div>
                    )
                  )
                })}
                {onPropose && answer.refs.length > 0 && (
                  <button
                    className="text"
                    disabled={busy || !selected.length || proposed}
                    onClick={() => {
                      onPropose(selected, byId.get(selected[0]).text.slice(0, 160))
                      setProposals((old) => [...old, selection])
                      toast('已加入草稿，请核对行动项并保存')
                    }}
                  >
                    <Plus />
                    {proposed ? '已加入待核对行动项' : '引用所选原文起草行动项'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
