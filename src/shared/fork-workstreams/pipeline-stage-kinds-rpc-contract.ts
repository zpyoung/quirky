import { z } from 'zod'
import { lensReportSchema, rulingSchema } from './workstream-pipeline-schema'
import {
  optionalIdParam,
  workspaceKeyParam,
  workstreamResult
} from './workstream-rpc-param-primitives'

export const STAGE_TASK_ACTION_VALUES = ['widen', 'redispatch', 'drop', 'stop', 'complete'] as const
export const TASK_EDGE_KIND_VALUES = ['dependency', 'ordering'] as const
export const SCOPED_WORKER_OP_VALUES = [
  'fork',
  'changed-paths',
  'audited-tree',
  'run-acceptance',
  'commit',
  'merge',
  'run-gate',
  'cleanup',
  'head'
] as const

const taskSpecInputSchema = z.object({
  id: z.string(),
  title: z.string(),
  contract: z.string(),
  acceptance: z.array(z.string()),
  scopeFiles: z.array(z.string()),
  memberKey: z.string(),
  dependsOn: z.array(z.string()),
  orderAfter: z.array(z.string())
})

const fixPacketSpecInputSchema = z.object({
  id: z.string(),
  findingIds: z.array(z.string()),
  scopeFiles: z.array(z.string()),
  acceptance: z.array(z.string()),
  brief: z.string(),
  memberKey: z.string()
})

export const workstreamStageTasksSubmitParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  tasks: z.array(taskSpecInputSchema)
})
export const workstreamStageTasksSubmitResult = workstreamResult

export const workstreamStageTasksAmendParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  add: z.array(taskSpecInputSchema).optional(),
  revise: z.array(taskSpecInputSchema.partial().extend({ id: z.string() })).optional(),
  reclassify: z
    .array(z.object({ from: z.string(), to: z.string(), as: z.enum(TASK_EDGE_KIND_VALUES) }))
    .optional()
})
export const workstreamStageTasksAmendResult = workstreamResult

export const workstreamStageTaskActionParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  taskId: z.string().min(1),
  action: z.enum(STAGE_TASK_ACTION_VALUES),
  addScope: z.array(z.string()).optional(),
  contract: z.string().optional(),
  head: z.string().optional(),
  reason: z.string()
})
export const workstreamStageTaskActionResult = workstreamResult

export const workstreamStageReworkParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  checkpointId: z.string().min(1),
  taskId: z.string().min(1),
  reason: z.string()
})
export const workstreamStageReworkResult = workstreamResult

export const workstreamStageLensReportParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  report: lensReportSchema
})
export const workstreamStageLensReportResult = workstreamResult

export const workstreamStageLensRelaunchParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  lensId: z.string().min(1)
})
export const workstreamStageLensRelaunchResult = workstreamResult

export const workstreamStageRulingsParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  rulings: z.array(rulingSchema)
})
export const workstreamStageRulingsResult = workstreamResult

export const workstreamStageFixPacketsParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  packets: z.array(fixPacketSpecInputSchema)
})
export const workstreamStageFixPacketsResult = workstreamResult

export const workstreamStageVetoParams = z.object({
  id: z.string(),
  findingId: z.string().min(1)
})
export const workstreamStageVetoResult = workstreamResult

export const pipelineScopedWorkerOpParams = z.object({
  workspaceKey: workspaceKeyParam,
  op: z.enum(SCOPED_WORKER_OP_VALUES),
  args: z.record(z.string(), z.unknown())
})
export const pipelineScopedWorkerOpResult = z.unknown()
