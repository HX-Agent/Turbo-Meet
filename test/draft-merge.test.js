import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeDraftOntoLatest } from '../web/draft-merge.ts'

const rows = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }]
const ss = (over = {}) => ({
  version: 1,
  purpose: { id: 'purpose', text: '原目的', refs: ['r1'] },
  problems: [],
  results: [],
  unresolved: [],
  source: { revision: 10, generatedAt: 100, engine: '本地规则' },
  ...over,
})

test('Draft merge · 以最新版为底保留本人改过的字段', () => {
  const base = {
    rev: 10,
    summary: '原摘要',
    rows,
    items: [
      {
        id: 'i1',
        kind: 'task',
        title: '原标题',
        owner: 'u1',
        due: '2026-12-31',
        reason: '',
        collaborators: [],
        refs: ['r1'],
        state: 'include',
      },
      {
        id: 'i2',
        kind: 'question',
        title: '问题',
        owner: '',
        due: '',
        reason: '',
        collaborators: [],
        refs: ['r2'],
        state: 'include',
      },
    ],
    structuredSummary: ss({
      problems: [{ id: 'p1', title: '问题一', status: 'pending', handling: '原处理', result: '', refs: ['r2'] }],
      results: [{ id: 'd1', kind: 'decision', title: '决定', status: 'pending', reason: '', refs: ['r1'], confirmed: false }],
      unresolved: [{ id: 'p1', title: '问题一', status: 'pending', owner: '', due: '', refs: ['r2'] }],
    }),
    taskChangeSuggestions: [{ taskId: 't1', action: 'cancel', reason: '原建议' }],
  }
  const local = {
    summary: '我方摘要',
    items: [
      { ...base.items[0], title: '我方标题' },
      { ...base.items[1] },
      {
        id: 'i3',
        kind: 'task',
        title: '我新增',
        owner: 'u3',
        due: '2027-01-01',
        reason: '',
        collaborators: [],
        refs: ['r3'],
        state: 'include',
      },
    ],
    structuredSummary: {
      ...base.structuredSummary,
      purpose: { ...base.structuredSummary.purpose, text: '我方目的' },
      problems: [{ ...base.structuredSummary.problems[0], handling: '我方处理' }],
      unresolved: [
        ...base.structuredSummary.unresolved,
        { id: 'i3', title: '我新增', status: 'pending', owner: 'u3', due: '2027-01-01', refs: ['r3'] },
      ],
    },
    taskChanges: [{ taskId: 't1', action: 'cancel', reason: '我方原因' }],
  }
  const latest = {
    rev: 12,
    summary: '服务器摘要',
    rows,
    items: [
      { ...base.items[0], due: '2027-02-01' },
      { ...base.items[1], owner: 'u2' },
      { id: 'i4', kind: 'decision', title: '服务器新增', refs: ['r3'], state: 'include' },
    ],
    structuredSummary: {
      version: 1,
      purpose: { id: 'purpose', text: '服务器目的', refs: ['r2'] },
      problems: [
        { ...base.structuredSummary.problems[0], title: '服务器改标题' },
        { id: 'p2', title: '服务器新增问题', status: 'pending', handling: '', result: '', refs: ['r3'] },
      ],
      results: [{ ...base.structuredSummary.results[0], status: 'resolved' }],
      unresolved: [{ ...base.structuredSummary.unresolved[0], due: '2027-03-01' }],
      source: { revision: 12, generatedAt: 200, engine: '本地规则' },
    },
    taskChangeSuggestions: [
      { taskId: 't1', action: 'cancel', reason: '服务器原因' },
      { taskId: 't2', action: 'reopen', reason: '服务器新增' },
    ],
  }
  const out = mergeDraftOntoLatest(base, local, latest)
  assert.equal(out.rev, 12)
  assert.equal(out.summary, '我方摘要')
  assert.deepEqual(
    out.items.map((i) => i.id),
    ['i1', 'i2', 'i4', 'i3'],
  )
  const i1 = out.items.find((i) => i.id === 'i1')
  assert.equal(i1.title, '我方标题')
  assert.equal(i1.due, '2027-02-01')
  assert.equal(i1.owner, 'u1')
  assert.equal(out.items.find((i) => i.id === 'i2').owner, 'u2')
  assert.equal(out.structuredSummary.purpose.text, '我方目的')
  assert.deepEqual(out.structuredSummary.purpose.refs, ['r2'])
  assert.equal(out.structuredSummary.problems[0].title, '服务器改标题')
  assert.equal(out.structuredSummary.problems[0].handling, '我方处理')
  assert.ok(out.structuredSummary.problems.some((p) => p.id === 'p2'))
  assert.equal(out.structuredSummary.results[0].status, 'resolved')
  assert.equal(out.structuredSummary.unresolved[0].due, '2027-03-01')
  assert.ok(out.structuredSummary.unresolved.some((u) => u.id === 'i3'))
  assert.equal(out.structuredSummary.source.revision, 12)
  assert.equal(out.structuredSummary.source.generatedAt, 200)
  assert.deepEqual(
    out.taskChanges.map((t) => [t.taskId, t.reason]),
    [
      ['t1', '我方原因'],
      ['t2', '服务器新增'],
    ],
  )
})

test('Draft merge · 本人删除的条目与撤销的建议生效，最新版新增保留', () => {
  const base = {
    rev: 3,
    summary: '摘要',
    rows,
    items: [
      { id: 'i1', kind: 'task', title: '一', owner: 'u1', due: '2026-12-31', reason: '', collaborators: [], refs: ['r1'], state: 'include' },
      { id: 'i2', kind: 'task', title: '二', owner: 'u1', due: '2026-12-31', reason: '', collaborators: [], refs: ['r2'], state: 'include' },
    ],
    structuredSummary: ss(),
    taskChangeSuggestions: [{ taskId: 't1', action: 'cancel', reason: '原' }],
  }
  const local = {
    summary: '摘要',
    items: [base.items[0]],
    structuredSummary: base.structuredSummary,
    taskChanges: [],
  }
  const latest = {
    rev: 4,
    summary: '摘要',
    rows,
    items: [
      { ...base.items[0], reason: '服务器补充' },
      base.items[1],
      { id: 'i3', kind: 'decision', title: '三', refs: ['r3'], state: 'include' },
    ],
    structuredSummary: base.structuredSummary,
    taskChangeSuggestions: [
      { taskId: 't1', action: 'cancel', reason: '原' },
      { taskId: 't2', action: 'reopen', reason: '新增' },
    ],
  }
  const out = mergeDraftOntoLatest(base, local, latest)
  assert.deepEqual(
    out.items.map((i) => i.id),
    ['i1', 'i3'],
  )
  assert.equal(out.items[0].reason, '服务器补充')
  assert.deepEqual(
    out.taskChanges.map((t) => t.taskId),
    ['t2'],
  )
})

test('Draft merge · 清理已不存在的原文引用', () => {
  const base = {
    rev: 1,
    summary: '摘要',
    rows,
    items: [{ id: 'i1', kind: 'task', title: '一', refs: ['r1', 'r2'], state: 'include' }],
    structuredSummary: ss({
      problems: [{ id: 'p1', title: '问题', status: 'pending', handling: '', result: '', refs: ['r1'] }],
    }),
    taskChangeSuggestions: [],
  }
  const local = { summary: '摘要', items: base.items, structuredSummary: base.structuredSummary, taskChanges: [] }
  const latest = { ...base, rev: 2, rows: [{ id: 'r2' }] }
  const out = mergeDraftOntoLatest(base, local, latest)
  assert.deepEqual(out.items[0].refs, ['r2'])
  assert.deepEqual(out.structuredSummary.purpose.refs, [])
  assert.deepEqual(out.structuredSummary.problems[0].refs, [])
})

test('Draft merge · 最新版重新生成后保留本人改过的旧条目并丢弃未改旧条目', () => {
  const base = {
    rev: 1,
    summary: '旧摘要',
    rows: [{ id: 'r1' }],
    items: [
      { id: 'old1', kind: 'task', title: '旧任务一', refs: ['r1'], state: 'include' },
      { id: 'old2', kind: 'task', title: '旧任务二', refs: ['r1'], state: 'include' },
    ],
    structuredSummary: ss(),
    taskChangeSuggestions: [],
  }
  const local = {
    summary: '旧摘要',
    items: [base.items[0], { ...base.items[1], title: '我改过旧任务二' }],
    structuredSummary: base.structuredSummary,
    taskChanges: [],
  }
  const latest = {
    rev: 5,
    summary: '新摘要',
    rows: [{ id: 'r9' }],
    items: [{ id: 'new1', kind: 'task', title: '新任务', refs: ['r9'], state: 'include' }],
    structuredSummary: ss({
      purpose: { id: 'purpose', text: '新目的', refs: ['r9'] },
      source: { revision: 5, generatedAt: 500, engine: '本地规则' },
    }),
    taskChangeSuggestions: [],
  }
  const out = mergeDraftOntoLatest(base, local, latest)
  assert.deepEqual(
    out.items.map((i) => i.title),
    ['新任务', '我改过旧任务二'],
  )
  assert.deepEqual(out.items[1].refs, [])
  assert.equal(out.summary, '新摘要')
  assert.equal(out.structuredSummary.purpose.text, '新目的')
})

test('Draft merge · 连续两次冲突仍保留上次合并的本人修改', () => {
  const item = { id: 'i1', kind: 'task', title: '原标题', due: 'd1', refs: ['r1'], state: 'include' }
  const u1 = {
    rev: 11,
    summary: 's',
    rows,
    items: [item],
    structuredSummary: ss({ source: { revision: 11, generatedAt: 110, engine: '本地规则' } }),
    taskChangeSuggestions: [],
  }
  const base0 = { ...u1, rev: 10, items: [{ ...item, due: 'd0' }] }
  const local = { summary: 's', items: [{ ...item, title: '我方标题' }], structuredSummary: u1.structuredSummary, taskChanges: [] }
  const merged1 = mergeDraftOntoLatest(base0, local, u1)
  assert.equal(merged1.items[0].title, '我方标题')
  assert.equal(merged1.items[0].due, 'd1')

  const u2 = {
    ...u1,
    rev: 12,
    items: [{ ...item, due: 'd2' }],
    structuredSummary: ss({ source: { revision: 12, generatedAt: 120, engine: '本地规则' } }),
  }
  const merged2 = mergeDraftOntoLatest(u1, merged1, u2)
  assert.equal(merged2.items[0].title, '我方标题')
  assert.equal(merged2.items[0].due, 'd2')
  assert.equal(merged2.rev, 12)
})
