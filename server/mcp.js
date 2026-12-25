import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
const base = (process.env.AMEET_URL || 'http://127.0.0.1:3860').replace(/\/$/, '')
const token = process.env.AMEET_TOKEN
if (!token) throw Error('请通过环境变量 AMEET_TOKEN 配置个人接口令牌')
const server = new McpServer({ name: 'ameet', version: '1.0.0' })
async function request(path, body, key) {
  const r = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.error)
  return data
}
const mid = { meeting_id: z.string().uuid() }
const participants = z.array(z.string().min(1)).max(200)
const query = {
  project_id: z.string().optional(),
  person: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
}
function register(name, description, inputSchema, fn, write = false) {
  server.registerTool(
    name,
    {
      description,
      inputSchema,
      annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: write },
    },
    async (args) => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await fn(args)) }] }
      } catch (e) {
        return { content: [{ type: 'text', text: e.message }], isError: true }
      }
    },
  )
}
register('list_people', '列出可邀请的企业人员 ID、姓名、部门和别名', {}, () => request('users'))
register(
  'create_meeting',
  '经用户确认后创建会议并站内邀请。start 为 Unix 毫秒，participants 为人员 ID，request_id 用于避免重试重复建会。',
  {
    title: z.string(),
    participants: participants.optional(),
    project_id: z.string().optional(),
    agenda: z.array(z.string()).optional(),
    context: z.record(z.string(), z.unknown()).optional(),
    start: z.number().int().optional(),
    duration: z.number().int().optional(),
    record: z.boolean().optional(),
    request_id: z.string().optional(),
  },
  ({ request_id, ...data }) => request('meetings', data, request_id),
  true,
)
register(
  'invite_participants',
  '经用户确认后邀请人员参加自己主持的会议',
  { ...mid, participants },
  ({ meeting_id, participants }) => request('meetings/' + meeting_id + '/invite', { participants }),
  true,
)
register('list_meetings', '按项目、人员和日期范围列出有权查看的会议', query, (args) =>
  request('meetings?' + new URLSearchParams(args)),
)
register('search_meetings', '检索会议、决策及有权限的原文', { ...query, q: z.string().min(1) }, (args) =>
  request('meetings?' + new URLSearchParams(args)),
)
const read = ({ meeting_id }) => request('meetings/' + meeting_id)
register('get_meeting_status', '查询会议状态和参会回复', mid, async (a) => {
  const { id, title, start, status, rsvp } = await read(a)
  return { id, title, start, status, rsvp }
})
register('get_meeting_summary', '获取摘要与未决问题，审核前仅主持人可读', mid, async (a) => {
  const { status, summary, items } = await read(a)
  return { status, summary, questions: items.filter((i) => i.kind === 'question') }
})
register('get_meeting_decisions', '查询决策和引用的原文 ID', mid, async (a) =>
  (await read(a)).items.filter((i) => i.kind === 'decision'),
)
register(
  'get_meeting_transcript',
  '分页读取有权限的会议原文，at 为秒',
  {
    ...mid,
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(200).default(80),
  },
  async (a) => {
    const { rows } = await read(a)
    return { total: rows.length, rows: rows.slice(a.offset, a.offset + a.limit) }
  },
)
register('get_meeting_tasks', '获取任务和最近回读的正式状态', mid, async (a) => {
  const m = await read(a),
    tasks = await request('tasks')
  return m.items
    .filter((i) => i.kind === 'task')
    .map((i) => ({ ...i, task: tasks.find((t) => t.id === i.task_id) }))
})
await server.connect(new StdioServerTransport())
