import React, { useRef, useState } from 'react'
import Integrations from './Integrations'
import Models from './Models'
import { Plus, Copy, Upload, ArrowUpRight, KeyRound, LogOut } from 'lucide-react'
import {
  api,
  useApp,
  Modal,
  PeopleSelect,
  day,
  time,
  fmt,
  go,
  Avatar,
  Badge,
  stateNames,
  Empty,
} from './common'
export const example =
  '[00:20] 林知远：决定优先测试控制接口，因为现场交付时间提前。\n[03:16] 林知远：李工下周三提交设备清单。\n[07:35] 陈思雨：陈工周五负责完成接口联调。\n[10:08] 张凯：现场的安装时间还没定。'
export function Create({ mode, date, project, meeting }) {
  const { uid, config, meetings, tasks, close, run, busy, toast } = useApp()
  const attempt = useRef(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [people, setPeople] = useState([]),
    [projectId, setProject] = useState(project || meeting?.project_id || ''),
    [text, setText] = useState(''),
    [audio, setAudio] = useState(null),
    [created, setCreated] = useState(meeting?.id),
    [ai, setAi] = useState(!!config.localAI),
    [cloud, setCloud] = useState(null),
    [remoteAudio, setRemoteAudio] = useState(null),
    [record, setRecord] = useState(false)
  const picked = meeting?.modelPlan?.audio || remoteAudio
  const importing = mode === 'import',
    schedule = mode === 'schedule'
  const activeAudio = (importing ? audio : record) && picked
  const initial = Date.now() + (schedule ? 3600000 : 0)
  const open = tasks.filter((t) => t.project_id === projectId && !['done', 'cancelled'].includes(t.status))
  const conflicts = meetings
    .filter((m) => m.project_id === projectId && m.status === 'published')
    .flatMap((m) => m.unresolved || [])
  function submit(e) {
    e.preventDefault()
    const data = new FormData(e.target)
    run(async () => {
      if (importing && !audio && !text.trim()) throw Error('请输入有效的会议原文或选择音频')
      if (text.length > 600000) throw Error('原文超出 60 万字，请分次导入')
      let mid = created
      if (!mid) {
        const payload = {
          title: data.get('title'),
          project_id: projectId.trim() || '日常协作',
          participants: people,
          duration: Number(data.get('duration') || 60),
          record: record || !!activeAudio,
          useAI: !!cloud || ai,
          localText: !cloud && ai,
          textModel: cloud?.ref,
          audioModel: activeAudio?.ref,
          liveAI: data.has('liveAI'),
          agenda: data.get('agenda') || '',
          start: data.get('start') ? Date.parse(data.get('start') + ':00+08:00') : undefined,
        }
        const fingerprint = JSON.stringify(payload)
        if (attempt.current?.fingerprint !== fingerprint)
          attempt.current = { fingerprint, key: crypto.randomUUID() }
        const result = await api('meetings', payload, { key: attempt.current.key })
        mid = result.id
        setCreated(mid)
      }
      if (importing) {
        const form = new FormData()
        if (audio) form.append('audio', audio)
        if (activeAudio && data.has('audioConsent')) form.append('audioConsent', activeAudio.ref)
        form.append('text', text)
        form.append('consent', 'true')
        await api('meetings/' + mid + '/import', form)
      }
      close()
      go('meeting/' + mid)
    })
  }
  return (
    <Modal title={importing ? '导入会议记录' : schedule ? '预约会议' : '发起会议'} close={close} wide>
      <form onSubmit={submit}>
        {!created ? (
          <>
            <label>
              会议主题
              <input required maxLength={120} name="title" placeholder="例如，项目进度协调会" autoFocus />
            </label>
            <div className="fields">
              <label>
                所属项目
                <input
                  list="projects"
                  value={projectId}
                  onChange={(e) => setProject(e.target.value)}
                  placeholder="日常协作"
                />
                <datalist id="projects">
                  {[...new Set(meetings.map((m) => m.project_id))].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </datalist>
              </label>
              {mode !== 'now' && (
                <label>
                  会议时间 · 北京时间
                  <input
                    type="datetime-local"
                    name="start"
                    required
                    defaultValue={(date || day(initial)) + 'T' + (date ? '10:00' : time(initial))}
                  />
                </label>
              )}
              {!importing && (
                <label>
                  时长
                  <select name="duration" defaultValue={60}>
                    {[15, 30, 45, 60, 90, 120, 180].map((v) => (
                      <option key={v} value={v}>
                        {v} 分钟
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {!importing && (
              <>
                <label>
                  议程与背景
                  <textarea name="agenda" placeholder="想讨论什么？需要做哪些决定？" rows={3} />
                </label>
                {(open.length > 0 || conflicts.length > 0) && (
                  <div className="hint">
                    <b>上次未完事项</b>
                    {open.map((t) => (
                      <p key={t.id}>
                        {t.title} · {t.due} · {stateNames[t.status]}
                      </p>
                    ))}
                    {conflicts.map((x, i) => (
                      <p key={i}>{x}</p>
                    ))}
                  </div>
                )}
              </>
            )}
            <div className="label">参会人 · 已选 {people.length} 位</div>
            <PeopleSelect value={people} onChange={setPeople} exclude={[uid]} />
            {!importing && (
              <label className="check">
                <input
                  type="checkbox"
                  name="record"
                  checked={record}
                  onChange={(e) => {
                    setRecord(e.target.checked)
                    setRemoteAudio(null)
                  }}
                  disabled={!config.asr && !config.models.asr}
                />
                分轨录音与转写{!config.asr && !config.models.asr && '（模型未安装）'}
              </label>
            )}
            {(record || audio) && config.models.asr && (
              <label className="check hint">
                <input
                  type="checkbox"
                  required={!config.asr}
                  checked={!!remoteAudio}
                  onChange={(e) => setRemoteAudio(e.target.checked ? config.models.asr : null)}
                />
                使用云端转写 · {config.models.asr.label}（{config.models.asr.model}）。将发送原始音频，
                {config.asr ? '不勾选时使用本地转写。' : '本地转写不可用。'}
              </label>
            )}
            {config.models.llm && (
              <label className="check hint">
                <input
                  type="checkbox"
                  checked={!!cloud}
                  onChange={(e) => setCloud(e.target.checked ? config.models.llm : null)}
                />
                允许会后向 {config.models.llm.label}（{config.models.llm.model}
                ）发送经代号处理的原文。敏感信息可能无法完全遮盖。
              </label>
            )}
            {config.localAI && !cloud && (
              <label className="check">
                <input type="checkbox" name="ai" checked={ai} onChange={(e) => setAi(e.target.checked)} />
                用本机 Qwen2.5 生成摘要和事项建议，耗时较长
              </label>
            )}
            {cloud && !importing && (
              <label className="check">
                <input type="checkbox" name="liveAI" />
                额外启用云端会议助手，每 {config.models.minutes}{' '}
                分钟整理新增原文，允许主持人按需提问。敏感信息可能无法完全遮盖。
              </label>
            )}
          </>
        ) : (
          <div className="hint">
            {meeting?.title || '会议已保存，可继续导入。'}
            {(meeting?.useAI || cloud) && (
              <p>
                {meeting?.aiLocal
                  ? '本场使用本机模型整理。'
                  : '已启用云端整理，导入的会议文字会发送到配置的云端模型。'}
              </p>
            )}
          </div>
        )}
        {importing && (
          <>
            <div className="row">
              <b>转写原文或会末结论</b>
              <button type="button" className="text" onClick={() => setText(example)}>
                填入示例
              </button>
            </div>
            <textarea
              rows={6}
              maxLength={600000}
              placeholder={'[00:12] 李工：下周三提交采购清单。\n支持直接粘贴或选择 TXT、SRT、VTT 文件'}
              value={text}
              onChange={(e) => setText(e.target.value)}
              required={!audio}
            />
            <label className="file">
              <Upload /> {audio ? audio.name : '选择原文或音视频文件'}
              <input
                type="file"
                accept=".txt,.vtt,.srt,.wav,.mp3,.mp4,.m4a,.flac,.webm,.ogg"
                onChange={async (e) => {
                  const f = e.target.files[0]
                  if (!f) return
                  e.target.value = ''
                  if (/\.(txt|srt|vtt)$/i.test(f.name)) {
                    if (f.size > 3 * 1024 * 1024) return toast('原文文件过大，请分次导入')
                    if (text.trim() && !confirm('替换当前填写的原文？')) return
                    setLoadingFile(true)
                    try {
                      const content = await f.text()
                      if (content.length > 600000) return toast('原文超过 60 万字，请分次导入')
                      setText(content)
                    } catch {
                      toast('文件读取失败，请重新选择')
                    } finally {
                      setLoadingFile(false)
                    }
                  } else if (!config.asr && !picked && (created || !config.models.asr))
                    toast('未安装语音模型，请导入文字记录')
                  else if (f.size > 300 * 1024 * 1024) toast('音视频文件不能超过 300 MB')
                  else setAudio(f)
                }}
              />
            </label>
            {audio && (
              <button
                type="button"
                className="text"
                onClick={() => {
                  setAudio(null)
                  if (!created) setRemoteAudio(null)
                }}
              >
                移除音频
              </button>
            )}
            <small>
              音视频最多 300 MB，最长 4 小时。原文最多 60 万字。
              {activeAudio ? '音频发送至云端。 ' : '音频在本地转写。 '}资料保留 {config.days} 天。
            </small>
            {activeAudio && (
              <label className="check hint">
                <input type="checkbox" name="audioConsent" required />
                已获得音频外发授权，同意将录音发送至 {picked.label}（{picked.model}）转写。
              </label>
            )}
            {audio && text.trim() && (
              <p className="warn">将同时导入文字和音频，若文字已是完整转写，请移除音频以免重复。</p>
            )}
            <label className="check">
              <input type="checkbox" required />
              我已获得资料处理授权，同意按以上方式整理和保存。
            </label>
          </>
        )}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy || loadingFile}>
            {busy ? '处理中…' : importing ? '生成纪要草稿' : schedule ? '确认预约' : '创建并前往会前准备'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
export function Invite({ m }) {
  const { run, close, toast, config, uid } = useApp()
  const guestControl = (m.chair || m.host) === uid
  const [selected, setSelected] = useState([]),
    [guest, setGuest] = useState('')
  const request = (revoke) =>
    run(async () => {
      const r = await api('meetings/' + m.id + '/guest', { revoke })
      setGuest(r.link || '')
      toast(revoke ? '已撤销' : '已生成访客链接')
    })
  return (
    <Modal close={close} title="邀请参会人">
      {config.demo && (
        <p className="hint">
          这里生成的链接仅限本机。异地试会请双击 AMeet 目录中的 start-internet.cmd，在独立空间发起会议。
        </p>
      )}
      {config.trial && guestControl && (
        <>
          <h3>互联网访客</h3>
          <p className="hint">
            {config.guestReady
              ? '复制下方访客链接发给同事，无需安装软件。临时试会经 Cloudflare 转发，建议使用非敏感内容。'
              : '正在等待公网连接。连接成功后可生成链接。'}
          </p>
          <p>
            请保持本机和 Docker 运行。链接最长有效 24
            小时，重启公网入口或重新生成后旧链接失效。撤销只阻止新访客加入。
          </p>
        </>
      )}
      {!config.trial && (
        <>
          <PeopleSelect value={selected} onChange={setSelected} exclude={[m.host, ...m.participants]} />
          <button
            className="primary full"
            disabled={!selected.length}
            onClick={() =>
              run(async () => {
                await api('meetings/' + m.id + '/invite', { participants: selected })
                close()
                toast('邀请已发送')
              })
            }
          >
            发送站内邀请
          </button>
          <h3>内部会议链接</h3>
          <CopyBox value={location.origin + '/#/meeting/' + m.id} />
          {guestControl && (
            <>
              <h3>临时访客</h3>
              <p>凭链接仅可加入音视频会议，24 小时内有效。生成新链接会使旧链接失效。</p>
            </>
          )}
        </>
      )}
      {guestControl && (
        <>
          {guest && (!config.trial || config.guestReady) && <CopyBox value={guest} />}
          <div className="inline">
            <button
              className={config.trial ? 'primary' : ''}
              disabled={config.trial && !config.guestReady}
              onClick={() => request(false)}
            >
              {config.trial ? '生成公网访客链接' : '生成访客链接'}
            </button>
            {(m.guestExpiry || guest) && <button onClick={() => request(true)}>撤销链接</button>}
          </div>
        </>
      )}
    </Modal>
  )
}
export function CopyBox({ value }) {
  const { toast } = useApp()
  return (
    <div className="inline copy">
      <input readOnly value={value} onFocus={(e) => e.target.select()} />
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            toast('已复制')
          } catch {
            toast('请选中文字后复制')
          }
        }}
      >
        <Copy />
        复制
      </button>
    </div>
  )
}
const proposalActionNames = { update: '建议更正', cancel: '建议取消', reopen: '建议重开' }
const proposalStateNames = { pending: '待审批', approved: '已批准', applied: '已批准生效', rejected: '已驳回' }
const deliveryStateNames = { pending: '待发送', sent: '已发送', acknowledged: '已读确认', failed: '发送失败' }
const feedbackSourceNames = { web: '网页反馈', external: '外部同步', proposal: '审批生效', meeting: '会议派发' }

export function TaskPanel({ t }) {
  const { run, close, uid, user, meetings, busy, toast } = useApp()
  const latest = t?.revision ?? t?.history.length
  const [revision, setRevision] = useState(latest)
  const stale = revision !== latest
  const [status, setStatus] = useState(t?.status === 'pending' ? 'doing' : 'done')
  const [reopenStatus, setReopenStatus] = useState('pending')
  const [detail, setDetail] = useState(null)
  const [actionProposal, setActionProposal] = useState(null)
  const [proposalReason, setProposalReason] = useState('')
  const loadDetail = async () => {
    if (!t?.id) return
    try {
      setDetail(await api('tasks/' + t.id))
    } catch {}
  }
  React.useEffect(() => {
    setDetail(null)
    setActionProposal(null)
    setProposalReason('')
    if (t?.id) void loadDetail()
  }, [t?.id, latest, t?.updated])
  if (!t)
    return (
      <Modal title="任务" close={close}>
        <Empty>任务已移交或无法访问</Empty>
      </Modal>
    )
  const m = meetings.find((m) => m.id === t.mid)
  const proposals = detail?.proposals || []
  const deliveries = detail?.deliveries || []
  const failedDeliveries = deliveries.filter((d) => d.status === 'failed' && d.canRetry)
  return (
    <Modal title="任务详情" close={close}>
      <h2>{t.title}</h2>
      <div className="inline">
        <Badge value={t.status} />
        <Avatar uid={t.owner} />
        {user(t.owner).name} · {t.due} 截止 · v{latest}
      </div>
      <p>{t.project_id}</p>
      {t.origin?.mid && t.origin.mid !== t.mid && meetings.some((x) => x.id === t.origin.mid) && (
        <button
          className="text"
          onClick={() => {
            close()
            go(
              'meeting/' +
                t.origin.mid +
                (t.origin.item_id ? '/' + encodeURIComponent(t.origin.item_id) : ''),
            )
          }}
        >
          查看首次派发会议 <ArrowUpRight />
        </button>
      )}
      {m && (
        <button
          className="text"
          onClick={() => {
            close()
            go('meeting/' + m.id)
          }}
        >
          {m.title}
          <ArrowUpRight />
        </button>
      )}
      {t.delivery ? (
        <div className="hint">
          {t.delivery.label} · {t.external_id || '待写入'} ·{' '}
          {t.delivery.paused
            ? '原连接已暂停，任务不会转发'
            : t.sync === 'ok'
              ? '同步于 ' + fmt(t.synced)
              : t.sync === 'pending'
                ? '发送中'
                : '同步失败'}{' '}
          {t.url && (
            <a href={t.url} target="_blank" rel="noreferrer">
              打开工单
            </a>
          )}
        </div>
      ) : t.status === 'cancelled' ? (
        t.host === uid && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.target))
              run(async () => {
                await api('tasks/' + t.id, { ...data, revision, reopen: true })
                close()
                toast('任务已重新打开')
              })
            }}
          >
            <label>
              重新打开任务
              <select name="status" value={reopenStatus} onChange={(e) => setReopenStatus(e.target.value)}>
                <option value="pending">恢复为待接收</option>
                <option value="doing">恢复为进行中</option>
              </select>
            </label>
            <textarea name="note" maxLength={600} placeholder="请填写重新打开任务的原因" required />
            <button className="primary full" disabled={busy || stale}>
              重新打开任务
            </button>
          </form>
        )
      ) : (
        [t.host, t.owner].includes(uid) && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.target))
              run(async () => {
                await api('tasks/' + t.id, { ...data, revision })
                close()
              })
            }}
          >
            <label>
              更新进展
              <select name="status" value={status} onChange={(e) => setStatus(e.target.value)}>
                {[
                  'doing',
                  'done',
                  'blocked',
                  'delay',
                  'wrong',
                  ...(t.host === uid ? ['pending', ...(t.status === 'done' ? [] : ['cancelled'])] : []),
                ].map((v) => (
                  <option key={v} value={v}>
                    {v === 'cancelled'
                      ? '取消任务（需填写原因，可由分派人重开）'
                      : v === 'doing'
                        ? '接收并开始'
                        : v === 'pending'
                          ? '重新指派'
                          : stateNames[v]}
                  </option>
                ))}
              </select>
            </label>
            {status === 'pending' && <Assign current={t.owner} />}
            {status === 'delay' && (
              <label>
                新截止日期
                <input type="date" name="due" min={day(Date.parse(t.due) + 86400000)} required />
              </label>
            )}
            <textarea
              name="note"
              maxLength={600}
              placeholder={
                status === 'cancelled' ? '请说明取消原因，取消后将停止提醒' : '补充完成依据、延期或误派原因'
              }
              required={['pending', 'wrong', 'blocked', 'delay', 'cancelled'].includes(status)}
            />
            {stale && (
              <p className="hint" role="alert">
                任务已有新进展，请先核对下方变更记录。
                <button className="text" type="button" onClick={() => setRevision(latest)}>
                  已核对最新记录
                </button>
              </p>
            )}
            <button className="primary full" disabled={busy || stale}>
              保存进展
            </button>
          </form>
        )
      )}
      {proposals.length > 0 && (
        <>
          <h3>更正与审批记录</h3>
          {proposals.map((p) => (
            <div key={p.id} className="history">
              <b>
                {proposalActionNames[p.action] || p.action} · {proposalStateNames[p.status] || p.status}
              </b>
              <small>
                提案人：{user(p.proposer).name} · 审批人：{user(p.decidedBy || p.approver).name} ·{' '}
                {fmt(p.decidedAt || p.createdAt)}
              </small>
              <small>
                {user(p.before.owner).name} · {p.before.due}（{stateNames[p.before.status] || p.before.status}） →{' '}
                {user(p.after.owner).name} · {p.after.due}（{stateNames[p.after.status] || p.after.status}）
              </small>
              {p.reason && <p>提案原因：{p.reason}</p>}
              {p.decisionReason && <p>审批意见：{p.decisionReason}</p>}
              {(p.canApprove || p.canReopen) && (
                <div className="inline">
                  {p.canApprove && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await api('task-changes/' + p.id + '/approve', {})
                            await loadDetail()
                          })
                        }
                      >
                        批准并生效
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setActionProposal({ id: p.id, mode: 'reject' })
                          setProposalReason('')
                        }}
                      >
                        驳回
                      </button>
                    </>
                  )}
                  {p.canReopen && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setActionProposal({ id: p.id, mode: 'reopen' })
                        setProposalReason('')
                      }}
                    >
                      重新打开审批
                    </button>
                  )}
                </div>
              )}
              {actionProposal?.id === p.id && (
                <div className="inlineReasonBox">
                  <input
                    maxLength={600}
                    value={proposalReason}
                    placeholder={actionProposal.mode === 'reject' ? '请填写驳回原因' : '请填写重新打开原因'}
                    onChange={(e) => setProposalReason(e.target.value)}
                  />
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !proposalReason.trim()}
                    onClick={() =>
                      run(async () => {
                        await api('task-changes/' + p.id + '/' + actionProposal.mode, {
                          reason: proposalReason.trim(),
                        })
                        setActionProposal(null)
                        setProposalReason('')
                        await loadDetail()
                      })
                    }
                  >
                    确认提交
                  </button>
                  <button type="button" className="text" onClick={() => setActionProposal(null)}>
                    取消
                  </button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {deliveries.length > 0 && (
        <>
          <div className="row">
            <h3>通知投递回执</h3>
            {failedDeliveries.length > 0 && (
              <button
                type="button"
                className="text"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await api('tasks/' + t.id + '/retry-deliveries', {})
                    toast('已补发 ' + r.retried + ' 条失败通知')
                    await loadDetail()
                  })
                }
              >
                补发全部失败项（{failedDeliveries.length}）
              </button>
            )}
          </div>
          {deliveries.map((d) => (
            <div key={d.id} className="history">
              <div className="row">
                <b>
                  {user(d.recipient).name} · {deliveryStateNames[d.status] || d.status}
                </b>
                {d.canRetry && (
                  <button
                    type="button"
                    className="text"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await api('task-deliveries/' + d.id + '/retry', {})
                        toast('通知已补发')
                        await loadDetail()
                      })
                    }
                  >
                    重试发送
                  </button>
                )}
              </div>
              <small>
                v{d.revision} · 尝试 {d.attempts} 次 · {fmt(d.acknowledgedAt || d.sentAt || d.createdAt)}
              </small>
              {d.lastError && <p className="warn">{d.lastError}</p>}
            </div>
          ))}
        </>
      )}
      <h3>变更记录</h3>
      {t.history
        .slice()
        .reverse()
        .map((h, i) => (
          <div key={i} className="history">
            <b>
              {user(h.by).name} · {stateNames[h.action] || h.action}
              {h.revision ? ' · v' + h.revision : ''}
            </b>
            <small>
              {fmt(h.at)}
              {h.source ? ' · ' + (feedbackSourceNames[h.source] || h.source) : ''} ·{' '}
              {h.oldDue && h.oldDue !== h.due ? h.oldDue + ' → ' : ''}
              {h.due}
            </small>
            {h.note && <p>{h.note}</p>}
          </div>
        ))}
    </Modal>
  )
}
function Assign({ current }) {
  const { users } = useApp()
  return (
    <label>
      新负责人
      <select name="owner" required>
        {users
          .filter((u) => !u.disabled && u.id !== current)
          .map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} · {u.department}
            </option>
          ))}
      </select>
    </label>
  )
}
export function Directory() {
  const { users, user, uid, setPanel } = useApp()
  const [q, setQ] = useState('')
  return (
    <section className="card">
      <div className="row">
        <h2>
          团队成员 <small>{users.length} 人</small>
        </h2>
        <div className="inline">
          <input type="search" placeholder="搜索成员" value={q} onChange={(e) => setQ(e.target.value)} />
          {user(uid).admin && (
            <button className="primary" onClick={() => setPanel({ edit: {} })}>
              <Plus />
              添加成员
            </button>
          )}
        </div>
      </div>
      {users
        .filter((u) => [u.name, u.id, u.department, u.position, ...u.aliases].join().includes(q))
        .map((u) => (
          <div key={u.id} className="line">
            <Avatar uid={u.id} />
            <div className="grow">
              <b>{u.name}</b>
              <small>
                {u.id} · {u.department || '未分部门'}
                {u.position ? ' · ' + u.position : ''}
                {u.disabled ? ' · 已停用' : ''}
              </small>
            </div>
            <span>{u.aliases.join('、')}</span>
            {user(uid).admin && <button onClick={() => setPanel({ edit: u })}>编辑</button>}
          </div>
        ))}
    </section>
  )
}
export function EditUser({ u }) {
  const { run, close, config } = useApp()
  return (
    <Modal close={close} title={u.id ? '编辑成员' : '添加成员'}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.target))
          run(async () => {
            await api('users', { ...data, createOnly: !u.id })
            close()
          })
        }}
      >
        <label>
          人员 ID
          <input
            name="id"
            required
            defaultValue={u.id}
            readOnly={!!u.id}
            placeholder="英文字母、数字、横线或下划线"
          />
        </label>
        <label>
          姓名
          <input name="name" required defaultValue={u.name} />
        </label>
        <label>
          部门
          <input name="department" defaultValue={u.department} />
        </label>
        <label>
          别名
          <input name="aliases" placeholder="张工、老张" defaultValue={u.aliases?.join('、')} />
        </label>
        {!config.demo && (
          <label>
            登录密码
            <input
              type="password"
              name="pass"
              placeholder="至少 10 位，编辑时留空保持不变"
              minLength={10}
              required={!u.id}
            />
          </label>
        )}
        <footer>
          <button className="primary">保存成员</button>
        </footer>
      </form>
      {!u.id && (
        <>
          <h3>批量导入 CSV</h3>
          <small>表头为 id,name,department,aliases,pass，按人员 ID 新增或覆盖。别名用 | 分隔。</small>
          <label className="file">
            <Upload />
            选择文件并导入
            <input
              type="file"
              accept=".csv"
              onChange={(e) => {
                const f = e.target.files[0]
                if (f && confirm('确认按人员 ID 更新目录和文件内指定的密码？'))
                  run(async () => {
                    await api('users', { csv: await f.text() })
                    close()
                  })
              }}
            />
          </label>
        </>
      )}
    </Modal>
  )
}
export function SettingsPage() {
  const { config, run, toast, user, uid, logout } = useApp()
  const [token, setToken] = useState('')
  const rotate = (revoke) => {
    if (confirm('现有接口令牌将立即失效，确定继续？'))
      run(async () => {
        setToken((await api('token', { revoke })).token || '')
        toast(revoke ? '已撤销' : '令牌仅显示一次')
      })
  }
  return (
    <section className="card">
      <div className="row">
        <h2>
          {user(uid).name} · {config.demo ? '本地体验' : '企业空间'}
        </h2>
        <button onClick={logout}>
          <LogOut />
          切换账号
        </button>
      </div>
      {config.demo && (
        <p className="hint">当前为本机免密体验，含示例数据。请勿导入机密资料。正式启用方式见项目 README。</p>
      )}
      <h3>服务配置</h3>
      {[
        ['浏览器会议', config.live ? '已配置 LiveKit' : '未配置'],
        [
          '中文转写',
          [config.asr ? '本地 Paraformer' : '', config.models.asr ? '可选云端' : '']
            .filter(Boolean)
            .join(' · ') || '未安装模型',
        ],
        [
          '纪要提取',
          [config.localAI ? '本机 Qwen2.5' : '本地规则', config.models.llm ? '可选云端' : '']
            .filter(Boolean)
            .join(' · '),
        ],
        ['任务去向', config.task ? '按项目配置 · 已有任务沿用原去向' : '新任务保存在本地'],
        ['事件通知', config.hook ? '签名 Webhook' : '仅站内通知'],
        ['资料保留', config.days + ' 天后清理录音与转写'],
      ].map(([k, v]) => (
        <div className="row setting" key={k}>
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
      {user(uid).admin && <Models />}
      {user(uid).admin && <Integrations />}
      <h3>API 与 MCP</h3>
      <p>
        个人令牌 90 天有效，继承你的会议访问权限，可创建会议、邀请成员和读取资料。发布须由主持人在网页确认。
      </p>
      {token && <CopyBox value={token} />}
      <div className="inline">
        <button onClick={() => rotate(false)}>
          <KeyRound />
          生成令牌
        </button>
        <button onClick={() => rotate(true)}>撤销令牌</button>
      </div>
    </section>
  )
}
