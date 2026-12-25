import React, { useState } from 'react'
import { api, useApp } from './common'
import './integrations.css'

const labels = {
  login: '统一登录',
  people: '人员与账号状态',
  organization: '组织架构与部门归属',
  positions: '岗位',
  tasks: '任务待办',
  messages: '会议与任务通知',
  reports: '报告推送',
}
const describe = (u) =>
  !u
    ? '新增账号'
    : [u.name, u.department || '未分部门', u.position, u.disabled ? '停用' : '启用']
        .filter(Boolean)
        .join(' · ')

export default function Integrations() {
  const { run, busy, toast } = useApp()
  const [open, show] = useState(false),
    [data, set] = useState(),
    [draft, edit] = useState(),
    [business, setBusiness] = useState('')
  const [batch, load] = useState(),
    [preview, view] = useState()
  function clear() {
    view(null)
    load(null)
  }
  function reset(value) {
    set(value)
    edit(value.sources)
    setBusiness(value.sources.business.join('、'))
    clear()
  }
  const sources = {
    ...draft,
    business: business
      .split(/[,，、\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  }
  const dirty = data && JSON.stringify(data.sources) !== JSON.stringify(sources)
  const save = () =>
    run(async () => {
      reset(await api('integrations/sources', { revision: data.revision, sources }))
      toast('来源已保存，未开启外部连接')
    })
  function select(e) {
    clear()
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    run(async () => {
      if (file.size > 2 * 1024 * 1024) throw Error('文件过大，请拆分为多个批次')
      let input
      try {
        input = JSON.parse(await file.text())
      } catch {
        throw Error('请使用 UTF-8 编码的 JSON 文件')
      }
      const batch = { ...input, revision: data.revision }
      const result = await api('integrations/directory', { batch })
      load(batch)
      view({ ...result, file: file.name })
    })
  }
  function apply() {
    run(async () => {
      const result = await api('integrations/directory', { batch, confirmation: preview.confirmation })
      clear()
      toast('已应用目录变更，涉及 ' + result.applied + ' 人')
      reset(await api('integrations'))
    })
  }
  return (
    <section className="integrations">
      <button
        className="text"
        disabled={busy}
        aria-expanded={open}
        onClick={() => {
          if (open) {
            show(false)
            clear()
          } else
            run(async () => {
              reset(await api('integrations'))
              show(true)
            })
        }}
      >
        企业系统接入 {open ? '−' : '＋'}
      </button>
      {open && data && (
        <>
          <p>
            按用途填写来源标识，可选飞书、企业微信、致远 OA
            或自定义名称。不同企业或租户请使用不同标识。留空表示本地处理或暂不接入。
          </p>
          <div className="hint">
            这里指定目录导入权限和后续接入计划。保存不会启用单点登录、任务外发或消息推送。实际连接以服务器配置为准。
          </div>
          <datalist id="sources">
            {['飞书', '企业微信', '致远OA', '用友ERP', 'TDMS'].map((n) => (
              <option value={n} key={n} />
            ))}
          </datalist>
          <div className="sourceGrid">
            {Object.entries(labels).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  disabled={busy}
                  list="sources"
                  maxLength={48}
                  placeholder="未指定"
                  value={draft[key]}
                  onChange={(e) => {
                    clear()
                    edit({ ...draft, [key]: e.target.value })
                  }}
                />
              </label>
            ))}
            <label>
              业务系统（多个用顿号分隔）
              <input
                disabled={busy}
                placeholder="如 TDMS、用友ERP"
                value={business}
                onChange={(e) => {
                  clear()
                  setBusiness(e.target.value)
                }}
              />
            </label>
          </div>
          <div className="inline">
            <button className="primary" disabled={!dirty || busy} onClick={save}>
              保存来源
            </button>
            <button disabled={busy} onClick={() => run(async () => reset(await api('integrations')))}>
              重新载入
            </button>
          </div>
          {!!data.directories.length && (
            <>
              <h3>目录导入</h3>
              <p>
                上传标准 JSON 文件预览，每批最多 500 人。仅按内部 ID
                绑定，未列出的账号保持不变。停用将撤销网页登录、个人令牌及报告订阅。
              </p>
              {data.directories.map((d) => (
                <small key={d.source}>
                  {d.source} · 已绑定 {d.people} 人 · {d.departments} 个部门 · 最新批次 {d.sequence}
                </small>
              ))}
              {!preview && (
                <label>
                  选择目录文件
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={select}
                    disabled={busy || dirty}
                  />
                </label>
              )}
              {dirty && <small>请先保存来源。</small>}
              {preview && (
                <div className="directoryPreview">
                  <b>
                    {preview.file} · {batch.source} · 批次 {batch.sequence} · {preview.changes.length} 人 ·{' '}
                    {preview.departments.length} 个部门
                  </b>
                  {preview.changes.some((c) => !c.before) && (
                    <p>新增账号未设置密码。正式环境请由管理员在通讯录中设置初始密码。</p>
                  )}
                  <div className="directoryRows">
                    {preview.departments.map((d) => (
                      <p key={d.id}>
                        {d.name}（{d.id}） · 上级 {d.parent || '无'}
                      </p>
                    ))}
                    {preview.changes.map((c) => (
                      <p key={c.uid}>
                        <b>{c.uid}</b>
                        {c.binding ? ' · 新绑定 ' : ' '}
                        {c.subject}
                        <br />
                        {describe(c.before)} → {describe(c.after)}
                      </p>
                    ))}
                  </div>
                  <div className="inline">
                    <button disabled={busy} className="primary" onClick={apply}>
                      确认应用目录变更
                    </button>
                    <button disabled={busy} onClick={clear}>
                      取消
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
