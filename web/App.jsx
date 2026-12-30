import React, { useState, useEffect, useRef, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LayoutDashboard,
  CalendarDays,
  CheckSquare2,
  Settings2,
  Bell,
  ChevronRight,
  Search,
  Users,
  Menu,
} from 'lucide-react'
import { api, Context, useApp, Logo, go, Modal, day, fmt, time, Avatar, Empty } from './common'
import { Dashboard, Tasks, Library } from './Dashboard'
import { Create, Invite, TaskPanel, SettingsPage, EditUser, Directory } from './Forms'
import { Meeting } from './Meeting'
import './app.css'
import './refinements.css'
import DeviceCheck from './DeviceCheck'

const Room = lazy(() => import('./Room'))
const nav = {
  home: ['工作台', LayoutDashboard],
  meetings: ['全部会议', CalendarDays],
  tasks: ['任务中心', CheckSquare2],
  people: ['通讯录', Users],
  settings: ['空间设置', Settings2],
}
function Auth({ session, login }) {
  const { busy } = useApp()
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  return (
    <div className="backdrop entrance">
      <section className="card login">
        <Logo />
        <h2>{session.setup ? '初始化管理员' : session.demo ? '选择体验身份' : '登录会议空间'}</h2>
        {session.needsAdmin && (
          <p className="hint">
            空间尚未启用。请联系服务器管理员在主机上运行 admin.cmd 创建首个账号，完成后刷新本页。
          </p>
        )}
        {session.trial && (
          <p className="hint">
            互联网试会 · 本机主持端
            {session.setup ? '。请设置英文或数字 ID、姓名和至少 10 位密码。访客无需账号。' : ''}
          </p>
        )}
        {session.demo ? (
          session.users
            .slice()
            .reverse()
            .map((u) => (
              <button
                className="line"
                disabled={busy}
                key={u.id}
                onClick={() => login({ uid: u.id }, setError)}
              >
                <Avatar uid={u.id} />
                {u.name}
                <small>{u.department}</small>
                <ChevronRight />
              </button>
            ))
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const body = Object.fromEntries(new FormData(e.currentTarget))
              setError('')
              login(body, setError)
            }}
          >
            <label>
              人员 ID
              <input
                name={session.setup ? 'id' : 'uid'}
                required
                autoComplete="username"
                autoCapitalize="none"
                placeholder="输入你的人员 ID"
                maxLength={64}
              />
            </label>
            {session.setup && (
              <label>
                姓名
                <input name="name" required maxLength={40} />
              </label>
            )}
            <label htmlFor="login-password">密码</label>
            <div className="passwordField">
              <input
                id="login-password"
                type={visible ? 'text' : 'password'}
                name="pass"
                placeholder="输入登录密码"
                autoComplete={session.setup ? 'new-password' : 'current-password'}
                minLength={10}
                maxLength={128}
                required
              />
              <button
                type="button"
                aria-pressed={visible}
                className="text"
                onClick={() => setVisible(!visible)}
              >
                {visible ? '隐藏' : '显示'}
              </button>
            </div>
            {error && (
              <p role="alert" className="warn">
                {error}
              </p>
            )}
            <button className="primary full" disabled={busy}>
              {busy ? '正在验证…' : session.setup ? '创建管理员' : '登录'}
            </button>
            {!session.setup && (
              <small className="loginHelp">持有访客邀请链接？请直接打开邀请链接入会。</small>
            )}
          </form>
        )}
      </section>
    </div>
  )
}
function Guest({ mid, code }) {
  const { run, busy } = useApp()
  const path = 'guest/' + mid
  const [m, setM] = useState(null),
    [room, setRoom] = useState(null),
    [err, setErr] = useState('')
  useEffect(() => {
    if (room) return
    let active = true,
      timer
    async function load() {
      try {
        const next = await api(path, { code })
        if (!active) return
        setM(next)
        setErr('')
      } catch (e) {
        if (!active) return
        setErr(e.message)
        if (e.status === 404) {
          setM(null)
          return
        }
      }
      timer = setTimeout(load, 6000)
    }
    load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [path, code, room])
  if (room)
    return (
      <Suspense fallback="连接中…">
        <Room room={room} m={m} leave={() => setRoom(null)} />
      </Suspense>
    )
  return (
    <div className="backdrop">
      <section className="card login">
        <Logo />
        <h2>{m?.title || '访客入会'}</h2>
        {err && (
          <p className="warn" role="alert">
            {err}
          </p>
        )}
        {!m && !err && <p>正在检查邀请链接…</p>}
        {m && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const name = new FormData(e.target).get('name')
              run(async () =>
                setRoom(await api(path, { name, code, consent: true, audioConsent: m.cloudAudio?.ref })),
              )
            }}
          >
            <label>
              你的姓名
              <input name="name" maxLength={32} required />
            </label>
            <DeviceCheck />
            <small>系统记录访客连接次数和在线区间，保留 {m.days} 天。</small>
            {(m.record || m.useAI) && (
              <label className="check">
                <input type="checkbox" required />
                同意{m.record ? '会议录音和转写，资料保留 ' + m.days + ' 天。' : ''}
                {m.liveAI
                  ? '会中和会后会将会议文字发送到云端模型，用于整理与主持人问答。'
                  : m.useAI
                    ? m.aiLocal
                      ? '会议内容由本地模型整理。'
                      : '会后将会议文字发送给云端模型整理。'
                    : ''}
              </label>
            )}
            {m.cloudAudio && (
              <label className="check">
                <input type="checkbox" required />
                同意将原始音频发送至 {m.cloudAudio.label}（{m.cloudAudio.model}）转写。
              </label>
            )}
            <button className="primary full" disabled={busy || m.status !== 'live'}>
              {m.status === 'live' ? '加入会议' : '等待主持人开始'}
            </button>
          </form>
        )}
      </section>
    </div>
  )
}
function Notices() {
  const { notices, close, run, setPanel } = useApp()
  return (
    <Modal title="通知" close={close}>
      <button className="text" onClick={() => run(() => api('seen', {}))}>
        全部标为已读
      </button>
      {notices.length ? (
        notices.map((n) => (
          <button
            className="line"
            key={n.id}
            onClick={() =>
              run(async () => {
                await api('seen', { id: n.id })
                if (n.task) setPanel({ task: n.task })
                else {
                  close()
                  go('meeting/' + n.mid)
                }
              })
            }
          >
            <span className={n.read ? '' : 'pip'} />
            <span className="grow">
              {n.title}
              <small>{fmt(n.time)}</small>
            </span>
            <ChevronRight />
          </button>
        ))
      ) : (
        <Empty>暂无通知</Empty>
      )}
    </Modal>
  )
}
function Incoming({ mid }) {
  const { meetings, notices, run } = useApp()
  const n = notices.find(
    (n) =>
      !n.read &&
      n.mid !== mid &&
      n.title.startsWith('会议已开始') &&
      meetings.some((m) => m.id === n.mid && m.status === 'live'),
  )
  if (!n) return null
  const respond = (accept) =>
    run(async () => {
      await api('seen', { id: n.id })
      if (accept) go('meeting/' + n.mid)
      else await api('meetings/' + n.mid + '/rsvp', { choice: 'declined' })
    })
  return (
    <section className="card incoming" role="alert">
      <b>{n.title}</b>
      <div className="inline">
        <button onClick={() => respond(false)}>拒绝</button>
        <button className="primary" onClick={() => respond(true)}>
          前往入会
        </button>
      </div>
    </section>
  )
}
function Layout({ page, arg, subpage, m, menu, setMenu }) {
  const { uid, meetings, notices, config, tasks, user, setPanel } = useApp()
  const [term, setTerm] = useState('')
  const projects = [...new Set(meetings.map((m) => m.project_id))]
  const pending = tasks.filter((t) => t.owner === uid && !['done', 'cancelled'].includes(t.status)).length
  const renderNav = ([k, [label, I]]) => (
    <button
      key={k}
      className={'navlink ' + (page === k || (page === 'meeting' && k === 'meetings') ? 'current' : '')}
      aria-current={page === k ? 'page' : undefined}
      onClick={() => {
        setMenu(false)
        go(k)
      }}
    >
      <I />
      {label}
      {k === 'tasks' && pending > 0 && <small>{pending}</small>}
    </button>
  )
  return (
    <div className={'shell ' + (menu ? 'opened' : '')}>
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}
      <aside>
        <div>
          <Logo />
          <div className="spaceName">
            <span className="sTile">
              <Users />
            </span>
            <span className="grow">
              <b>{config.trial ? '互联网试会' : config.demo ? '团队体验空间' : '企业会议空间'}</b>
              <small>
                {config.trial
                  ? config.guestReady
                    ? '访客入口已连接'
                    : '访客入口未连接'
                  : config.demo
                    ? '本机 · 示例数据'
                    : '团队协作'}
              </small>
            </span>
          </div>
          <nav>{Object.entries(nav).slice(0, 4).map(renderNav)}</nav>
          <div className="sectionLabel">我的项目</div>
          <div className="projectList">
            {projects.map((p, i) => (
              <button
                key={p}
                className={'navlink ' + (page === 'project' && arg === p ? 'current' : '')}
                onClick={() => go('project/' + encodeURIComponent(p))}
              >
                <span className={'square c' + (i % 6)} />
                <span className="truncate">{p}</span>
              </button>
            ))}
          </div>
        </div>
        <div>
          {renderNav(['settings', nav.settings])}
          <button className="profile" onClick={() => go('settings')}>
            <Avatar uid={uid} />
            <div className="grow">
              <b>{user(uid).name}</b>
              <small>{user(uid).department || uid}</small>
            </div>
            <ChevronRight size={16} />
          </button>
        </div>
      </aside>
      <div className="content">
        <div className="top">
          <div className="inline">
            <button
              className="icon menu"
              aria-expanded={menu}
              aria-label="打开菜单"
              onClick={() => setMenu(true)}
            >
              <Menu />
            </button>
            <h2>
              {nav[page]?.[0] ||
                { meeting: '会议详情', project: '项目会议', search: '搜索结果' }[page] ||
                '工作台'}
            </h2>
            <span className="date">
              {Number(day().slice(5, 7))} 月 {Number(day().slice(-2))} 日　星期
              {'日一二三四五六'[new Date(day()).getUTCDay()]}
            </span>
          </div>
          <div className="inline">
            <form
              className="searchbox"
              onSubmit={(e) => {
                e.preventDefault()
                go('search/' + encodeURIComponent(term))
              }}
            >
              <Search size={17} />
              <input
                aria-label="搜索"
                placeholder="搜索会议、原文、决策…"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
            </form>
            <button
              title="搜索"
              className="icon menu"
              onClick={() => {
                go('search/')
                requestAnimationFrame(() => document.getElementById('librarySearch')?.focus())
              }}
            >
              <Search />
            </button>
            <button className="icon bell" title="通知" onClick={() => setPanel({ notices: true })}>
              <Bell />
              {notices.some((n) => !n.read) && <span className="pip" />}
            </button>
          </div>
        </div>
        <main>
          {page === 'meeting' ? (
            <Meeting key={arg} m={m} from={subpage} />
          ) : ['meetings', 'project', 'search'].includes(page) ? (
            <Library
              key={page + arg}
              project={page === 'project' ? arg : ''}
              search={page === 'search' ? arg : ''}
              base={page + '/' + encodeURIComponent(arg)}
              view={subpage}
            />
          ) : page === 'tasks' ? (
            <Tasks key={arg} initial={arg} />
          ) : page === 'people' ? (
            <Directory />
          ) : page === 'settings' ? (
            <SettingsPage />
          ) : (
            <Dashboard />
          )}
        </main>
      </div>
    </div>
  )
}
function App() {
  const [route, setRoute] = useState(location.hash),
    [session, setSession] = useState(null),
    [data, setData] = useState(null),
    [meeting, setMeeting] = useState(null),
    [panel, setPanel] = useState({}),
    [busy, setBusy] = useState(false),
    [message, toast] = useState(''),
    [room, setRoom] = useState(null),
    [menu, setMenu] = useState(false)
  const version = useRef(0)
  const [, page = 'home', raw = '', code] = route.split('/')
  let arg = raw
  try {
    arg = decodeURIComponent(raw)
  } catch {}
  const mid = page === 'meeting' ? arg : null
  const m = meeting?.id === mid ? meeting : null
  const user = (uid) =>
    (data || session)?.users?.find((u) => u.id === uid) || {
      name: uid === 'system' ? '系统' : uid === 'office' ? '办公系统' : uid || '未指定',
    }
  const close = () => setPanel({})
  const activeRoute = useRef(route)
  const locked = useRef(false)
  const [offline, setOffline] = useState('')
  const [attempt, setAttempt] = useState(0)
  const invalidate = () => {
    version.current++
    setRoom(null)
    setMeeting(null)
    setData(null)
    close()
    setSession(null)
    setAttempt((n) => n + 1)
  }
  async function refresh() {
    if (!session?.uid || page === 'guest' || route !== location.hash) return
    const n = ++version.current
    try {
      const [res, detail] = await Promise.all([
        api('workspace'),
        mid ? api('meetings/' + encodeURIComponent(mid)) : null,
      ])
      if (n !== version.current || route !== location.hash) return
      if (res.uid !== session.uid) {
        invalidate()
        return
      }
      setData(res)
      setOffline('')
      if (mid) {
        setMeeting(detail)
        if (!detail.permissions?.invite) setPanel((current) => (current.invite ? {} : current))
        if (detail.status !== 'live') setRoom(null)
      }
    } catch (e) {
      if (n !== version.current || route !== location.hash) return
      if (e.status === 401) {
        invalidate()
        return
      }
      if (mid && [403, 404].includes(e.status)) {
        setMeeting(null)
        toast(e.message)
        go('meetings')
        return
      }
      setOffline(e.message)
    }
  }
  async function run(f) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try {
      await f()
      await refresh()
    } catch (e) {
      toast(e.message)
      if (e.status === 401 && session?.uid) invalidate()
      else if (e.status === 409) await refresh()
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  const login = (body, onError) =>
    run(async () => {
      try {
        await api(session?.setup ? 'setup' : 'login', body)
        sessionStorage.removeItem('choose')
        setSession(await api('session'))
      } catch (e) {
        onError(e.message)
        if (session?.demo) toast(e.message)
      }
    })
  const logout = () =>
    run(async () => {
      await api('logout', {})
      sessionStorage.setItem('choose', '1')
      go()
      location.reload()
    })
  const join = (m, consent) =>
    run(async () => {
      const grant = await api('meetings/' + m.id + '/join', {
        consent,
        audioConsent: m.modelPlan?.audio?.ref,
      })
      if (route === location.hash) setRoom(grant)
    })
  useEffect(() => {
    const onHash = () => {
      if (!window.dispatchEvent(new Event('ameet-navigate', { cancelable: true }))) {
        history.replaceState(null, '', activeRoute.current || location.pathname)
        return
      }
      version.current++
      activeRoute.current = location.hash
      setRoute(location.hash)
      setMeeting(null)
      close()
      setMenu(false)
      setRoom(null)
      window.scrollTo(0, 0)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setMenu(false)
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  useEffect(() => {
    if (session || page === 'guest') return
    let active = true
    api('session')
      .then(async (s) => {
        if (s.demo && !s.uid && !sessionStorage.getItem('choose')) {
          await api('login', { uid: 'u0' })
          s = await api('session')
        }
        if (active) {
          setOffline('')
          setSession(s)
        }
      })
      .catch((e) => {
        if (active) setOffline(e.message)
      })
    return () => {
      active = false
    }
  }, [attempt, session, page])
  useEffect(() => {
    if (!session?.uid || page === 'guest') return
    let timer,
      running = false,
      pending = false,
      cancelled = false
    const safe = async () => {
      if (running) {
        pending = true
        return
      }
      running = true
      do {
        pending = false
        await refresh()
      } while (pending && !cancelled)
      running = false
    }
    safe()
    const events = new EventSource('/api/events')
    events.onmessage = () => {
      clearTimeout(timer)
      timer = setTimeout(safe, 100)
    }
    let reconnect = false
    events.onerror = () => {
      reconnect = true
    }
    events.onopen = () => {
      if (reconnect) safe()
      reconnect = false
    }
    const recover = () => {
      if (!document.hidden) safe()
    }
    const lost = () => setOffline('网络已断开，当前内容可能不是最新版本')
    window.addEventListener('online', safe)
    window.addEventListener('offline', lost)
    document.addEventListener('visibilitychange', recover)
    const interval = setInterval(recover, 30000)
    return () => {
      cancelled = true
      events.close()
      clearTimeout(timer)
      clearInterval(interval)
      window.removeEventListener('online', safe)
      window.removeEventListener('offline', lost)
      document.removeEventListener('visibilitychange', recover)
      version.current++
    }
  }, [session, route])
  useEffect(() => {
    if (message) {
      const t = setTimeout(() => toast(''), 4000)
      return () => clearTimeout(t)
    }
  }, [message])
  const value = { ...data, user, setPanel, close, run, toast, busy, join, logout }
  return (
    <Context.Provider value={value}>
      {offline && page !== 'guest' && (
        <div className="offline" role="alert">
          {offline}
          <button onClick={() => (session?.uid ? refresh() : setAttempt((n) => n + 1))}>重新连接</button>
        </div>
      )}
      {page === 'guest' ? (
        <Guest key={route} mid={arg} code={code} />
      ) : session && !session.uid ? (
        <Auth session={session} login={login} />
      ) : !data ? (
        <div className="backdrop">
          <Logo />
        </div>
      ) : (
        <>
          {room && m ? (
            <Suspense fallback={<Empty>连接会议中…</Empty>}>
              <Room
                m={m}
                room={room}
                leave={() => {
                  setRoom(null)
                  void refresh()
                }}
              />
            </Suspense>
          ) : (
            <Layout page={page} arg={arg} subpage={code} m={m} menu={menu} setMenu={setMenu} />
          )}
          {(panel.create || panel.import) && (
            <Create
              mode={panel.create || 'import'}
              project={panel.project}
              date={panel.date}
              meeting={panel.import ? m : null}
            />
          )}
          {panel.invite && m?.permissions?.invite && <Invite m={m} key={m.roleRev || 0} />}
          {panel.task && <TaskPanel key={panel.task} t={data.tasks.find((t) => t.id === panel.task)} />}
          {panel.edit && <EditUser u={panel.edit} />}
          {panel.notices && <Notices />}
          {!room && !Object.keys(panel).length && <Incoming mid={mid} />}
        </>
      )}
      {message && (
        <div role="status" className="toast">
          {message}
        </div>
      )}
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')).render(<App />)
