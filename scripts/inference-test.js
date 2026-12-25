import { offline } from '../server/inference.js'
import { parseText } from '../server/extract.js'
import assert from 'node:assert/strict'
const rows = parseText(
  '林知远：决定提前启动电气设计，因为采购交期有风险。\n李工：李工下周三提交变频器参数表。\n张工：安装窗口还没定。',
)
const result = await offline(
  { start: Date.parse('2026-12-14T10:00:00+08:00'), title: '交付协调会', agenda: '确认测试台架交期' },
  [{ id: 'u1', name: '李明远', aliases: ['李工'] }],
  [],
  rows,
)
assert.ok(result.summary.length > 3)
assert.ok(result.items.some((i) => i.kind === 'task' && i.owner === 'u1' && i.due === '2026-12-23'))
console.log(
  result.engine,
  result.summary,
  result.items.map((i) => i.title),
)
