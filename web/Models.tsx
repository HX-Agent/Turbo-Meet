import { useState } from 'react'
import type { Dashboard, Policy, ModelKind } from '../server/model-contracts.ts'
import { api, fmt, useApp } from './common'
import './models.css'
const intervals: Policy['minutes'][] = [3, 5, 10, 15]
const usage = (value: number | null) => (value == null ? '—' : value.toLocaleString('zh-CN'))
const status = new Map(Object.entries({ ok: '成功', failed: '失败', timeout: '超时', cancelled: '取消' }))
async function fetchDashboard(): Promise<Dashboard> {
  const [{ dashboardSchema }, raw] = await Promise.all([
    import('../server/model-contracts.ts'),
    api('models'),
  ])
  const result = dashboardSchema.safeParse(raw)
  if (!result.success) throw Error('模型管理数据格式异常，请检查服务版本后重新载入')
  return result.data
}
export default function Models() {
  const {
    run,
    busy,
    toast,
  }: {
    run: (work: () => Promise<void>) => Promise<void>
    busy: boolean
    toast: (text: string) => void
  } = useApp()
  const [data, set] = useState<Dashboard | null>(null),
    [draft, edit] = useState<Policy>(),
    [probe, setProbe] = useState('')
  const load = async () => {
    const result = await fetchDashboard()
    set(result)
    edit(result.policy)
    setProbe('')
  }
  const save = () =>
    run(async () => {
      if (!draft) return
      await api('models', draft)
      await load()
      toast('已保存，新建会议使用新配置')
    })
  const test = (kind: ModelKind) =>
    run(async () => {
      if (!draft || !data) return
      const ref = draft[kind]
      const p = data.profiles.find((v) => v.ref === ref)
      if (
        !p ||
        !confirm(
          '向「' +
            p.label +
            '」发送' +
            (kind === 'asr' ? '一秒静音' : '固定测试文字') +
            '检查响应，可能产生费用。继续？',
        )
      )
        return
      setProbe('正在测试 ' + p.label + '…')
      try {
        await api('models/probe', { kind, ref })
        setProbe(p.label + ' · 响应校验通过')
      } catch (e) {
        setProbe(p.label + ' · ' + (e instanceof Error ? e.message : '连接失败'))
      }
      set(await fetchDashboard())
    })
  return (
    <section className="models">
      <button
        className="text"
        aria-expanded={!!data}
        disabled={busy}
        onClick={() => (data ? set(null) : run(load))}
      >
        AI 模型管理 {data ? '−' : '＋'}
      </button>
      {data && draft && (
        <>
          <p>
            按用途选择服务器已配置的模型。云端只作为新会议的可选项，每场单独授权。已创建的会议继续使用原连接。
          </p>
          <div className="modelChoices">
            {(['asr', 'llm'] as const).map((kind) => {
              const list = data.profiles.filter((p) => p.kind === kind)
              const missing = draft[kind] && !list.some((p) => p.ref === draft[kind])
              const label = kind === 'asr' ? '云端语音转写' : '云端文字分析'
              return (
                <div key={kind}>
                  <strong>{label}</strong>
                  <select
                    disabled={busy}
                    aria-label={label}
                    value={draft[kind]}
                    onChange={(e) => {
                      edit({ ...draft, [kind]: e.target.value })
                      setProbe('')
                    }}
                  >
                    <option value="">不提供云端选项</option>
                    {missing && (
                      <option value={draft[kind]} disabled>
                        原连接不可用
                      </option>
                    )}
                    {list.map((p) => (
                      <option value={p.ref} key={p.ref}>
                        {p.label} · {p.model}
                      </option>
                    ))}
                  </select>
                  <small>
                    {kind === 'asr'
                      ? data.options.localASR
                        ? '本地 Paraformer 可用'
                        : '本地语音模型未安装'
                      : data.options.local
                        ? '本机 Qwen2.5 和规则可用'
                        : '本地规则可用'}
                  </small>
                  <button
                    disabled={busy || !draft[kind] || !!missing}
                    aria-label={'测试' + label}
                    onClick={() => test(kind)}
                  >
                    测试连接
                  </button>
                </div>
              )
            })}
          </div>
          {!data.profiles.length && (
            <p className="hint">暂无云端连接。请在服务器配置模型清单，密钥仅由服务器读取。</p>
          )}
          {probe && (
            <p role="status" className="hint">
              {probe}
            </p>
          )}
          <div className="inline modelActions">
            <label>
              会中增量分析
              <select
                disabled={busy}
                value={draft.minutes}
                onChange={(e) => {
                  const minutes = intervals.find((n) => n === Number(e.target.value))
                  if (minutes) edit({ ...draft, minutes })
                }}
              >
                {intervals.map((n) => (
                  <option key={n} value={n}>
                    每 {n} 分钟
                  </option>
                ))}
              </select>
            </label>
            <button
              className="primary"
              disabled={
                busy ||
                (draft.llm === data.policy.llm &&
                  draft.asr === data.policy.asr &&
                  draft.minutes === data.policy.minutes)
              }
              onClick={save}
            >
              保存模型设置
            </button>
            <button disabled={busy} onClick={() => run(load)}>
              重新载入
            </button>
          </div>
          <h3>近 30 天调用</h3>
          <p>
            包括连接测试和重试。每次请求单独计量，音频按各轨提交时长累计。费用按配置单价估算，缺少单价或用量时显示横线。
          </p>
          {!data.stats.length && <small>暂无调用记录</small>}
          {data.stats.map((v) => (
            <div key={v.kind + v.model} className="modelUsage">
              <strong>
                {v.kind === 'llm' ? '分析' : '转写'} · {v.model}
              </strong>
              <span>
                {v.calls} 次 · {v.failures} 次未成功 · 平均 {Math.round(v.average)} ms
              </span>
              <span>
                {v.kind === 'llm'
                  ? '输入 / 输出 Token　' +
                    usage(v.inputs) +
                    ' / ' +
                    usage(v.outputs) +
                    ' · 输入用量覆盖 ' +
                    v.metered +
                    '/' +
                    v.calls
                  : v.audio == null
                    ? '音频 —'
                    : '音频 ' + (v.audio / 60000).toFixed(2) + ' 分钟'}
              </span>
              <span>
                估算费用 {v.cost == null ? '—' : '¥ ' + (v.cost / 1000000).toFixed(6)} · 计价覆盖 {v.priced}/
                {v.calls}
              </span>
            </div>
          ))}
          {!!data.recent.length && (
            <details>
              <summary>最近 {data.recent.length} 次调用</summary>
              {data.recent.map((r, i) => (
                <p key={i}>
                  {fmt(r.at_ms)} · {r.operation} · {r.model} · {status.get(r.outcome) || r.outcome} ·{' '}
                  {r.elapsed_ms} ms
                </p>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  )
}
