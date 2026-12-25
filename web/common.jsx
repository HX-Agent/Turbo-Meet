import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { X, ChevronRight, FileText, CalendarDays, AudioLines, Video, Inbox, Check } from 'lucide-react'
export const Context = createContext()
export const useApp = () => useContext(Context)
export const stateNames = {
  scheduled: '待开始',
  live: '进行中',
  processing: '整理中',
  failed: '处理异常',
  review: '待审核',
  published: '已发布',
  cancelled: '已取消',
  doing: '进行中',
  pending: '待接收',
  wrong: '反馈误派',
  delay: '已延期',
  done: '已完成',
  blocked: '已阻塞',
  accepted: '已接受',
  declined: '已拒绝',
}
export const kinds = {
  purpose: '会议目的',
  topic: '讨论议题',
  viewpoint: '关键观点',
  decision: '决策记录',
  task: '行动项',
  question: '未决问题',
  fact: '事实陈述',
}
export const day = (t = Date.now()) => new Date(+t + 28800000).toISOString().slice(0, 10)
export const time = (t) => new Date(+t + 28800000).toISOString().slice(11, 16)
export const fmt = (t) => day(t).slice(5).replace('-', '/') + ' ' + time(t)
export const stamp = (n) =>
  n == null ? '文字' : new Date(Math.floor(n) * 1000).toISOString().slice(n >= 3600 ? 11 : 14, 19)
export const go = (s = 'home') => {
  location.hash = '/' + s
}
export const overdue = (t) => !['done', 'cancelled'].includes(t.status) && t.due < day()
/** @param {string} path @param {unknown} [body] @param {{ key?: string, signal?: AbortSignal }} [options] */
export async function api(path, body, { key, signal } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    body instanceof FormData ? 600000 : body === undefined ? 20000 : 120000,
  )
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel)
  try {
    const opts = { signal: controller.signal }
    if (body !== undefined) {
      opts.method = 'POST'
      if (body instanceof FormData) opts.body = body
      else {
        opts.headers = { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }
        opts.body = JSON.stringify(body)
      }
    }
    const r = await fetch('/api/' + path, opts)
    const v = await r.json().catch(() => null)
    if (!r.ok || v === null)
      throw Object.assign(
        Error(v?.error || (r.status === 413 ? '上传文件过大' : '服务暂时不可用，请稍后重试')),
        { status: r.status },
      )
    return v
  } catch (e) {
    if (e.status || signal?.aborted) throw e
    throw Error(controller.signal.aborted ? '请求超时，请检查网络后重试' : '暂时无法连接服务器，请检查网络')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}
export function useLeaveGuard(dirty) {
  useEffect(() => {
    if (!dirty) return
    const before = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    const navigate = (e) => {
      if (!confirm('仍有未保存的修改，确定离开并放弃这些内容？')) e.preventDefault()
    }
    window.addEventListener('beforeunload', before)
    window.addEventListener('ameet-navigate', navigate)
    return () => {
      window.removeEventListener('beforeunload', before)
      window.removeEventListener('ameet-navigate', navigate)
    }
  }, [dirty])
}
export function Logo() {
  return (
    <span className="brand">
      <img alt="" width="35" height="35" src="/logo.svg" />
      AMeet
    </span>
  )
}
export function Modal({ title, children, close, wide = false }) {
  const dialog = useRef(null)
  const { busy } = useApp()
  const active = useRef(document.activeElement)
  const onClose = useRef()
  onClose.current = () => {
    if (!busy) close()
  }
  useEffect(() => {
    const box = dialog.current,
      from = active.current
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!box.contains(document.activeElement)) box.focus()
    function key(e) {
      if (e.key === 'Escape') onClose.current()
      if (e.key !== 'Tab') return
      const controls = [...box.querySelectorAll('a[href],button,input,textarea,select,summary')].filter(
        (el) => !el.disabled && el.getClientRects().length,
      )
      if (!controls.length) return
      const first = controls[0],
        last = controls.at(-1)
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
        e.preventDefault()
        last.focus()
      }
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      document.body.style.overflow = previous
      from?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div className="veil">
      <section
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={'modal ' + (wide ? 'wide' : '')}
      >
        <header className="row">
          <h2>{title}</h2>
          <button className="icon" title="关闭" disabled={busy} onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}
export function Empty({ children = '暂无内容' }) {
  return (
    <div className="empty">
      <Inbox size={30} />
      {children}
    </div>
  )
}
export function Avatar({ uid }) {
  const { user } = useApp(),
    u = user(uid)
  return (
    <span
      title={u.name}
      className={'avatar c' + (Array.from(uid).reduce((a, c) => a + c.charCodeAt(0), 0) % 6)}
    >
      {u.name[0]}
    </span>
  )
}
export function Faces({ m }) {
  const a = [m.host, ...m.participants]
  return (
    <div className="faces">
      {a.slice(0, 4).map((uid) => (
        <Avatar key={uid} uid={uid} />
      ))}
      {a.length > 4 && <span className="avatar">+{a.length - 4}</span>}
    </div>
  )
}
export function Badge({ value }) {
  return <span className={'badge ' + value}>{stateNames[value] || value}</span>
}
export function MeetingRow({ m }) {
  const type =
    m.imported || m.media?.length
      ? 'audio'
      : m.status === 'scheduled'
        ? 'cal'
        : m.status === 'live'
          ? 'video'
          : m.status === 'review'
            ? 'draft'
            : 'doc'
  const I = { audio: AudioLines, cal: CalendarDays, doc: FileText, video: Video, draft: FileText }[type]
  return (
    <button className="line meetingRow" onClick={() => go('meeting/' + m.id)}>
      <span className={'glyph ' + type}>
        <I size={21} />
      </span>
      <span className="grow">
        <b>{m.title}</b>
        <small>
          {fmt(m.start)} <i /> {m.project_id}
        </small>
      </span>
      <Faces m={m} />
      <Badge value={m.status} />
      <ChevronRight className="muted" size={16} />
    </button>
  )
}
export function TaskRow({ t, short }) {
  const { setPanel, user } = useApp()
  return (
    <button className="line taskRow" onClick={() => setPanel({ task: t.id })}>
      <span className={'tick ' + t.status}>{t.status === 'done' && <Check size={14} />}</span>
      <span className="grow">
        <b>{t.title}</b>
        <small>{short ? t.project_id : user(t.owner).name + ' · ' + t.project_id}</small>
      </span>
      {!short && <Badge value={t.status} />}
      <span className={overdue(t) ? 'warn' : 'muted'}>
        {overdue(t) ? '已逾期' : t.due === day() ? '今天' : t.due.slice(5).replace('-', '/')}
      </span>
    </button>
  )
}
export function PeopleSelect({ value, onChange, exclude = [] }) {
  const { users } = useApp()
  const [q, setQ] = useState('')
  const toggle = (id) => onChange(value.includes(id) ? value.filter((i) => i !== id) : [...value, id])
  return (
    <div className="chooser">
      <input
        aria-label="查找成员"
        placeholder="按姓名、部门或别名查找"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div>
        {users
          .filter(
            (u) =>
              (!u.disabled || value.includes(u.id)) &&
              !exclude.includes(u.id) &&
              [u.name, u.id, u.department, ...u.aliases].join(' ').includes(q),
          )
          .map((u) => (
            <button
              aria-pressed={value.includes(u.id)}
              className={value.includes(u.id) ? 'selected' : ''}
              key={u.id}
              type="button"
              onClick={() => toggle(u.id)}
            >
              <Avatar uid={u.id} />
              {u.name} <small>{u.department}</small>
              {value.includes(u.id) && <Check size={15} />}
            </button>
          ))}
      </div>
    </div>
  )
}
