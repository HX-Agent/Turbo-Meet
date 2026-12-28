import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { day, rules, normalize, similar, due } from './extract.ts'

function infer(data) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./local/run.js', import.meta.url)), [], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    })
    const timer = setTimeout(
      () => {
        child.kill()
        reject(Error('模型处理超时'))
      },
      Math.min(1800000, 120000 * data.parts.length),
    )
    child.once('error', reject)
    child.once('message', (m) => (m.error ? reject(Error('模型执行失败')) : resolve(m.results)))
    child.once('exit', () => {
      clearTimeout(timer)
      reject(Error('模型进程已退出'))
    })
    child.send(data)
  })
}
export async function offline(m, users, previous, rows, speaker) {
  const date = day(m.started || m.start)
  const base = rules(rows, date, users, previous, speaker)
  const parts = [[]]
  let size = 0
  for (const [i, r] of rows.entries()) {
    const text = r.text.slice(0, 1450)
    if (size + text.length > 1450 || parts.at(-1).length >= 20) {
      parts.push([])
      size = 0
    }
    parts.at(-1).push({ number: i + 1, text })
    size += text.length
  }
  if (parts.length > 25 || rows.some((r) => r.text.length > 1450))
    return { ...base, engine: '本地规则 · 已超出小模型处理范围' }
  const results = await infer({ parts, title: m.title, agenda: m.agenda })
  const items = [...base.items]
  for (const [idx, result] of results.entries()) {
    for (const suggestion of result.items) {
      const ref = parts[idx].find((r) => r.number === suggestion.source)
      if (!ref || !suggestion.title.trim()) continue
      const source = rows[ref.number - 1]
      const related = items.filter((i) => i.refs.includes(source.id))
      if (related.length || items.some((i) => similar(i.title, suggestion.title))) continue
      if (suggestion.kind === 'task' && /不[做再用需]|取消|暂缓|可能|建议|已完成/.test(source.text))
        continue
      const extra = normalize(
        [{ ...suggestion, refs: [source.id], due: due(source.text, date) }],
        rows,
        users,
        previous,
        speaker,
      )
      for (const item of extra) {
        if (item.kind === 'task') item.state = 'hold'
        items.push(item)
      }
    }
  }
  return {
    engine: '本地 Qwen2.5 + 规则',
    summary:
      results
        .map((x) => x.summary.trim())
        .join('\n')
        .slice(0, 5800) || base.summary,
    items,
  }
}
