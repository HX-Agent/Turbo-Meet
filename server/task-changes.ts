import { z } from 'zod'

const identifier = z.string().trim().min(1).max(120)
const ids = z.array(identifier).max(200)

export const taskStatusSchema = z.enum([
  'pending',
  'doing',
  'done',
  'blocked',
  'delay',
  'wrong',
  'cancelled',
])
export type TaskStatus = z.infer<typeof taskStatusSchema>

export const taskChangeActionSchema = z.enum(['update', 'cancel', 'reopen'])
export type TaskChangeAction = z.infer<typeof taskChangeActionSchema>

export const taskProposalStatusSchema = z.enum(['pending', 'approved', 'rejected', 'applied'])
export type TaskProposalStatus = z.infer<typeof taskProposalStatusSchema>

export const taskDeliveryStatusSchema = z.enum(['pending', 'sent', 'acknowledged', 'failed'])
export type TaskDeliveryStatus = z.infer<typeof taskDeliveryStatusSchema>

export const taskSnapshotSchema = z.object({
  title: z.string().trim().min(1).max(500),
  owner: z.string().max(120),
  due: z.string().max(10),
  collaborators: ids.default([]),
  status: taskStatusSchema,
})
export type TaskSnapshot = z.infer<typeof taskSnapshotSchema>

export const taskChangeSuggestionSchema = z.object({
  taskId: identifier,
  action: z.enum(['cancel', 'reopen']),
  reason: z.string().trim().max(600).default(''),
})
export type TaskChangeSuggestion = z.infer<typeof taskChangeSuggestionSchema>

export const taskProposalDecisionSchema = z.object({
  reason: z.string().trim().max(600).default(''),
})

export const taskFeedbackSchema = z.object({
  status: taskStatusSchema,
  note: z.string().trim().max(600).default(''),
  due: z.string().default(''),
  owner: z.string().max(120).optional(),
  revision: z.number().int().nonnegative().optional(),
  reopen: z.boolean().default(false),
  source: z.enum(['web', 'external', 'proposal']).optional(),
})
export type TaskFeedbackInput = z.infer<typeof taskFeedbackSchema>

export const taskProposalSchema = z.object({
  id: identifier,
  taskId: identifier,
  meetingId: identifier,
  projectId: identifier,
  meetingRev: z.number().int().nonnegative(),
  baseRevision: z.number().int().nonnegative(),
  action: taskChangeActionSchema,
  before: taskSnapshotSchema,
  after: taskSnapshotSchema,
  proposer: identifier,
  approver: identifier,
  itemId: identifier.nullable(),
  reason: z.string().max(1000).default(''),
  status: taskProposalStatusSchema,
  createdAt: z.number().int().nonnegative(),
  decidedBy: identifier.optional(),
  decidedAt: z.number().int().nonnegative().optional(),
  decisionReason: z.string().max(600).optional(),
  appliedRevision: z.number().int().positive().optional(),
})
export type TaskProposal = z.infer<typeof taskProposalSchema>

export const taskDeliverySchema = z.object({
  id: identifier,
  taskId: identifier,
  proposalId: identifier.nullable(),
  meetingId: identifier,
  recipient: identifier,
  revision: z.number().int().positive(),
  channel: z.literal('in_app'),
  title: z.string().min(1).max(600),
  status: taskDeliveryStatusSchema,
  attempts: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  sentAt: z.number().int().nonnegative().optional(),
  acknowledgedAt: z.number().int().nonnegative().optional(),
  lastError: z.string().max(600).optional(),
})
export type TaskDelivery = z.infer<typeof taskDeliverySchema>

export interface TaskSnapshotSource {
  title: string
  owner: string
  due: string
  collaborators?: string[]
  status?: TaskStatus
}

export interface TaskRecord extends TaskSnapshotSource {
  id: string
  host: string
  mid: string
  project_id: string
  status: TaskStatus
  members?: string[]
  history: Array<Record<string, unknown>>
}

export interface TranscriptRow {
  id: string
  at?: number | null
  speaker?: string
  text: string
}

export interface ReviewItemLike {
  id: string
  kind: string
  title: string
  reason?: string
  owner?: string
  due?: string
  target?: string
  refs?: string[]
  collaborators?: string[]
  state: 'include' | 'hold' | 'omit'
  manual?: boolean
}

export interface PreviewEvidence {
  id: string
  at: number | null
  speaker: string
  text: string
}

export interface PublishPreviewCreate {
  itemId: string
  title: string
  owner: string
  due: string
  collaborators: string[]
  manual: boolean
  evidence: PreviewEvidence[]
}

export interface PublishPreviewProposal {
  itemId: string | null
  taskId: string
  action: TaskChangeAction
  approver: string
  before: TaskSnapshot
  after: TaskSnapshot
  reason: string
  evidence: PreviewEvidence[]
}

export interface PublishPreviewDeferred {
  itemId: string
  kind: string
  title: string
  state: 'hold' | 'include'
  reason: string
}

export interface PublishPreview {
  create: PublishPreviewCreate[]
  proposals: PublishPreviewProposal[]
  deferred: PublishPreviewDeferred[]
  unchangedCount: number
}

export function taskSnapshot(t: TaskSnapshotSource): TaskSnapshot {
  return {
    title: t.title,
    owner: t.owner,
    due: t.due,
    collaborators: [...(t.collaborators || [])],
    status: t.status || 'pending',
  }
}

export function itemSnapshot(item: TaskSnapshotSource, status: TaskStatus = 'pending'): TaskSnapshot {
  return {
    title: item.title,
    owner: item.owner,
    due: item.due,
    collaborators: [...(item.collaborators || [])],
    status,
  }
}

export function sameTaskSnapshot(a: TaskSnapshot, b: TaskSnapshot): boolean {
  return (
    a.title === b.title &&
    a.owner === b.owner &&
    a.due === b.due &&
    a.status === b.status &&
    JSON.stringify(a.collaborators || []) === JSON.stringify(b.collaborators || [])
  )
}

export function deliveryIdFor(taskId: string, revision: number, uid: string): string {
  return 'task-delivery:' + taskId + ':' + revision + ':' + uid
}

export function canViewTaskProposal(proposal: TaskProposal, uid: string, task?: TaskRecord | null): boolean {
  if (proposal.approver === uid || proposal.proposer === uid) return true
  if (!task) return false
  return (
    task.host === uid ||
    task.owner === uid ||
    !!task.collaborators?.includes(uid) ||
    !!task.members?.includes(uid)
  )
}

export function canRetryDelivery(
  delivery: TaskDelivery,
  uid: string,
  task?: TaskRecord | null,
  proposal?: TaskProposal | null,
): boolean {
  return (
    delivery.recipient === uid ||
    task?.host === uid ||
    proposal?.approver === uid
  )
}

function evidenceFor(refs: string[] | undefined, rowsById: Map<string, TranscriptRow>): PreviewEvidence[] {
  const out: PreviewEvidence[] = []
  for (const ref of refs || []) {
    const row = rowsById.get(ref)
    if (!row) continue
    out.push({
      id: row.id,
      at: row.at ?? null,
      speaker: row.speaker || '',
      text: row.text.slice(0, 140),
    })
  }
  return out
}

export function buildPublishPreview(
  items: ReviewItemLike[],
  rows: TranscriptRow[],
  existingTasks: TaskRecord[],
  taskChanges: TaskChangeSuggestion[] = [],
): PublishPreview {
  const rowsById = new Map(rows.map((r) => [r.id, r]))
  const tasksById = new Map(existingTasks.map((t) => [t.id, t]))
  const create: PublishPreviewCreate[] = []
  const proposals: PublishPreviewProposal[] = []
  const deferred: PublishPreviewDeferred[] = []
  let unchangedCount = 0

  for (const item of items) {
    if (item.kind === 'question' && item.state === 'include') {
      deferred.push({
        itemId: item.id,
        kind: item.kind,
        title: item.title,
        state: 'include',
        reason: '未决问题不直接进入执行任务列表',
      })
      continue
    }
    if (item.kind === 'task' && item.state === 'hold') {
      deferred.push({
        itemId: item.id,
        kind: item.kind,
        title: item.title,
        state: 'hold',
        reason: item.owner && item.due ? '已暂缓，暂不进入执行任务列表' : '负责人或日期待确认，暂不进入执行任务列表',
      })
      continue
    }
    if (item.kind !== 'task' || item.state !== 'include') continue
    const evidence = evidenceFor(item.refs, rowsById)
    const target = item.target ? tasksById.get(item.target) : undefined
    if (!target) {
      create.push({
        itemId: item.id,
        title: item.title,
        owner: item.owner || '',
        due: item.due || '',
        collaborators: [...(item.collaborators || [])],
        manual: !!item.manual,
        evidence,
      })
      continue
    }
    const before = taskSnapshot(target)
    const after = itemSnapshot(
      {
        title: item.title,
        owner: item.owner || target.owner,
        due: item.due || target.due,
        collaborators: item.collaborators || [],
      },
      target.status,
    )
    if (sameTaskSnapshot(before, after)) {
      unchangedCount++
      continue
    }
    proposals.push({
      itemId: item.id,
      taskId: target.id,
      action: 'update',
      approver: target.host,
      before,
      after,
      reason: item.reason || '',
      evidence,
    })
  }

  for (const change of taskChanges) {
    const target = tasksById.get(change.taskId)
    if (!target) continue
    const before = taskSnapshot(target)
    const after: TaskSnapshot = {
      ...before,
      status: change.action === 'cancel' ? 'cancelled' : 'pending',
    }
    proposals.push({
      itemId: null,
      taskId: target.id,
      action: change.action,
      approver: target.host,
      before,
      after,
      reason: change.reason || '',
      evidence: [],
    })
  }

  return { create, proposals, deferred, unchangedCount }
}
