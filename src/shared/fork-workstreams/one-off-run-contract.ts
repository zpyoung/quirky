import { z } from 'zod'
import type { WorkspaceKey } from '../folder-workspace-types'
import { isWorkspaceKey } from '../workspace-scope'
import { trackerRefSchema, workstreamSchema, workstreamSummarySchema } from './workstream-schema'

export const ONE_OFF_RUN_ERROR_CODES = [
  'one_off_goal_required',
  'one_off_run_active',
  'workspace_in_other_workstream',
  'one_off_pipeline_unavailable',
  'pipeline_not_found',
  'one_off_orchestrator_unavailable',
  'not_found',
  'not_one_off',
  'already_archived'
] as const

export type OneOffRunErrorCode = (typeof ONE_OFF_RUN_ERROR_CODES)[number]

export const ONE_OFF_PIPELINE_BLOCK_VALUES = ['needs-git', 'invalid'] as const

export type OneOffPipelineBlock = (typeof ONE_OFF_PIPELINE_BLOCK_VALUES)[number]

export type OneOffWarning =
  | { kind: 'dirty-files'; count: number }
  | { kind: 'live-agent'; label: string }

const workspaceKeyParam = z.custom<WorkspaceKey>(
  (value) => typeof value === 'string' && isWorkspaceKey(value),
  { message: 'invalid workspace key' }
)

const oneOffWarningSchema: z.ZodType<OneOffWarning> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dirty-files'), count: z.number().int().min(0) }),
  z.object({ kind: z.literal('live-agent'), label: z.string() })
])

export const workstreamOneOffPreflightParams = z.object({
  workspaceKey: workspaceKeyParam,
  hostId: z.string().optional()
})
export const workstreamOneOffPreflightResult = z.object({
  workspaceLabel: z.string(),
  isFolder: z.boolean(),
  activeRun: z
    .object({
      workstreamId: z.string(),
      name: z.string(),
      stageName: z.string().nullable(),
      stageIndex: z.number().int().min(0),
      stageCount: z.number().int().min(0)
    })
    .nullable(),
  otherWorkstream: z.object({ id: z.string(), name: z.string() }).nullable(),
  dirtyFiles: z.array(z.string()),
  liveAgentSessions: z.array(z.object({ label: z.string() })),
  pipelines: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      available: z.boolean(),
      reason: z.enum(ONE_OFF_PIPELINE_BLOCK_VALUES).nullable(),
      stageCount: z.number().int().min(0),
      stages: z.array(z.object({ id: z.string(), name: z.string() }))
    })
  )
})

export const workstreamOneOffStartParams = z.object({
  workspaceKey: workspaceKeyParam,
  hostId: z.string().optional(),
  pipelineId: z.string(),
  goal: z.string().optional(),
  tracker: trackerRefSchema.nullable().optional(),
  startStageId: z.string().optional(),
  orchestratorAgent: z.string().optional(),
  orchestratorModel: z.string().nullable().optional()
})
export const workstreamOneOffStartResult = z.object({
  workstream: workstreamSchema,
  warnings: z.array(oneOffWarningSchema)
})

export const workstreamOneOffStopParams = z.object({ workstreamId: z.string() })
export const workstreamOneOffStopResult = z.object({ workstream: workstreamSchema })

export const workstreamOneOffListParams = z.object({
  workspaceKey: workspaceKeyParam.optional(),
  hostId: z.string().optional(),
  all: z.boolean().optional(),
  includeActive: z.boolean().optional()
})
export const workstreamOneOffListResult = z.object({ runs: z.array(workstreamSummarySchema) })

export type WorkstreamOneOffPreflightParams = z.infer<typeof workstreamOneOffPreflightParams>
export type WorkstreamOneOffPreflightResult = z.infer<typeof workstreamOneOffPreflightResult>
export type WorkstreamOneOffStartParams = z.infer<typeof workstreamOneOffStartParams>
export type WorkstreamOneOffStartResult = z.infer<typeof workstreamOneOffStartResult>
export type WorkstreamOneOffStopParams = z.infer<typeof workstreamOneOffStopParams>
export type WorkstreamOneOffStopResult = z.infer<typeof workstreamOneOffStopResult>
export type WorkstreamOneOffListParams = z.infer<typeof workstreamOneOffListParams>
export type WorkstreamOneOffListResult = z.infer<typeof workstreamOneOffListResult>
