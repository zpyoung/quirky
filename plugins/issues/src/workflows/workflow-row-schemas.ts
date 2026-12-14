import { z } from 'zod'
import { pipelineResource } from '../pipeline-contract'
import { isWorkspaceKey } from '../projects'
import type { WorkspaceKey } from '../projects'

const WorkspaceKeySchema = z.custom<WorkspaceKey>(
  (value) => typeof value === 'string' && isWorkspaceKey(value)
)

export const PinnedPlanSchema = z.object({
  action: z.enum(['worktree_run', 'new_workstream', 'feed_workstream', 'hand_to_bot']),
  pipelineId: z.string().nullable(),
  pipelineRev: z.number().nullable(),
  pipelineHash: z.string().nullable(),
  pipelineName: z.string().nullable(),
  repoId: z.string().nullable(),
  baseRef: z.string().nullable(),
  workspaceKey: WorkspaceKeySchema.nullable(),
  orchestratorAgent: z.string().nullable(),
  orchestratorModel: z.string().nullable(),
  workstreamId: z.string().nullable(),
  botId: z.string().nullable(),
  summary: z.string(),
  hash: z.string()
})

export const WorkstreamResourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('one-off'),
    workstreamId: z.string(),
    worktreeId: z.string().nullable(),
    workspaceKey: WorkspaceKeySchema,
    label: z.string()
  }),
  z.object({ kind: z.literal('workstream'), workstreamId: z.string(), label: z.string() }),
  z.object({
    kind: z.literal('todo'),
    workstreamId: z.string(),
    todoId: z.string(),
    label: z.string()
  }),
  z.object({
    kind: z.literal('bot-item'),
    botId: z.string(),
    itemId: z.string(),
    label: z.string()
  })
])

// Imported rows can carry worktree and workspace metadata absent from a provider receipt.
export const StepResourceSchema = z.union([WorkstreamResourceSchema, pipelineResource])
export type StepResource = z.infer<typeof StepResourceSchema>

export const LaunchIntentSchema = z.object({
  worktreeName: z.string().nullable(),
  branchName: z.string().nullable(),
  title: z.string()
})

export const FailureSchema = z.object({ stepId: z.string(), reason: z.string() })

const ReviewIdentitySchema = z.object({
  provider: z.enum(['github', 'gitlab']),
  repo: z.string(),
  number: z.number()
})

/** What a step records about its outcome; `reconcilingSince`, `review` and `branchHead` are engine bookkeeping. */
export const StepResultSchema = z.object({
  prUrl: z.string().optional(),
  filedIssueUid: z.string().optional(),
  error: z.string().optional(),
  reconcilingSince: z.number().optional(),
  dispatchedAttempt: z.number().int().positive().optional(),
  review: ReviewIdentitySchema.optional(),
  branchHead: z.string().optional()
})
export type StepResult = z.infer<typeof StepResultSchema>

/** Parses a stored JSON column; null when the column is null. A malformed value is a store bug and throws. */
export function parseStored<T>(schema: z.ZodType<T>, json: string | null): T | null {
  return json === null ? null : schema.parse(JSON.parse(json))
}
