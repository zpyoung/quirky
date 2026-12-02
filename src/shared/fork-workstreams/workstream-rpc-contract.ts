import { z } from 'zod'
import type { WorkspaceKey } from '../folder-workspace-types'
import { isWorkspaceKey } from '../workspace-scope'
import {
  closePreviewSchema,
  trackerRefSchema,
  workerCapSchema,
  workstreamSchema,
  workstreamSummarySchema
} from './workstream-schema'

export const WORKSTREAM_RPC_METHODS = [
  'workstream.list',
  'workstream.get',
  'workstream.readDoc',
  'workstream.create',
  'workstream.updateSettings',
  'workstream.attachMember',
  'workstream.detachMember',
  'workstream.todoAdd',
  'workstream.todoUpdate',
  'workstream.todoReorder',
  'workstream.log',
  'workstream.milestone',
  'workstream.escalate',
  'workstream.escalationAnswer',
  'workstream.attachFile',
  'workstream.closePreview',
  'workstream.closeCommit',
  'workstream.reopen'
] as const

export type WorkstreamRpcMethod = (typeof WORKSTREAM_RPC_METHODS)[number]

/** The subset a paired phone may call. */
export const WORKSTREAM_MOBILE_RPC_METHODS = [
  'workstream.list',
  'workstream.get',
  'workstream.readDoc',
  'workstream.escalationAnswer'
] as const

export const WORKSTREAM_ERROR_CODES = [
  'workstream_not_found',
  'not_owner',
  'workstream_archived',
  'todo_not_found',
  'todo_ids_mismatch',
  'workstream_not_archived',
  'worker_not_member',
  'invalid_worker_cap',
  'workstream_name_required',
  'tracker_already_linked',
  'tracker_not_found',
  'workspace_in_other_workstream',
  'cannot_remove_attached',
  'workstream_worker_cap',
  'attachment_outside_workstream',
  'attachment_too_large',
  'attachment_source_missing'
] as const

export type WorkstreamErrorCode = (typeof WORKSTREAM_ERROR_CODES)[number]

const workspaceKeyParam = z.custom<WorkspaceKey>(
  (value) => typeof value === 'string' && isWorkspaceKey(value),
  { message: 'invalid workspace key' }
)

const idParams = z.object({ id: z.string() })
const workstreamResult = z.object({ workstream: workstreamSchema })
// orchestrator-facing calls omit id and resolve it from the verified caller session
const optionalIdParam = z.string().optional()

export const workstreamListParams = z.object({
  archived: z.boolean().optional(),
  query: z.string().optional()
})
export const workstreamListResult = z.object({ workstreams: z.array(workstreamSummarySchema) })

export const workstreamGetParams = z.object({ id: optionalIdParam })
export const workstreamGetResult = z.object({
  workstream: workstreamSchema,
  liveWorkerCount: z.number().int().min(0)
})

export const workstreamReadDocParams = z.object({
  id: z.string(),
  doc: z.enum(['brief', 'plan', 'log'])
})
export const workstreamReadDocResult = z.object({ text: z.string() })

export const workstreamCreateParams = z.object({
  name: z.string().optional(),
  tracker: trackerRefSchema.optional(),
  orchestratorAgent: z.string(),
  orchestratorModel: z.string().optional()
})
export const workstreamCreateResult = workstreamResult

export const workstreamUpdateSettingsParams = z.object({
  id: z.string(),
  workerCap: workerCapSchema.optional(),
  defaultWorkerAgent: z.string().optional()
})
export const workstreamUpdateSettingsResult = workstreamResult

export const workstreamMemberParams = z.object({
  id: z.string(),
  hostId: z.string(),
  workspaceKey: workspaceKeyParam
})
export const workstreamAttachMemberParams = workstreamMemberParams
export const workstreamAttachMemberResult = workstreamResult
export const workstreamDetachMemberParams = workstreamMemberParams
export const workstreamDetachMemberResult = workstreamResult

export const workstreamTodoAddParams = z.object({ id: optionalIdParam, text: z.string() })
export const workstreamTodoAddResult = workstreamResult
export const workstreamTodoUpdateParams = z.object({
  id: optionalIdParam,
  todoId: z.string(),
  text: z.string().optional(),
  state: z.enum(['open', 'in-progress', 'done']).optional(),
  ownerSessionId: z.string().nullable().optional()
})
export const workstreamTodoUpdateResult = workstreamResult
export const workstreamTodoReorderParams = z.object({
  id: optionalIdParam,
  todoIds: z.array(z.string())
})
export const workstreamTodoReorderResult = workstreamResult

export const workstreamLogParams = z.object({ id: optionalIdParam, text: z.string() })
export const workstreamLogResult = z.void()
export const workstreamMilestoneParams = workstreamLogParams
export const workstreamMilestoneResult = z.void()

export const workstreamEscalateParams = z.object({
  workstreamId: optionalIdParam,
  workerSessionId: z.string(),
  requestId: z.string().optional(),
  question: z.string(),
  options: z.array(
    z.object({ id: z.string(), label: z.string(), description: z.string().optional() })
  )
})
export const workstreamEscalateResult = z.object({ escalationId: z.string() })

export const workstreamEscalationAnswerParams = z.object({
  escalationId: z.string(),
  optionId: z.string().optional(),
  text: z.string().optional()
})
export const workstreamEscalationAnswerResult = z.void()

export const workstreamAttachFileParams = z.object({
  id: optionalIdParam,
  workerSessionId: z.string(),
  path: z.string()
})
export const workstreamAttachFileResult = z.object({ destinationPath: z.string() })

export const workstreamClosePreviewParams = idParams
export const workstreamClosePreviewResult = closePreviewSchema

export const workstreamCloseCommitParams = z.object({
  id: z.string(),
  removeWorkspaceKeys: z.array(z.string())
})
export const workstreamCloseCommitResult = workstreamResult

export const workstreamReopenParams = idParams
export const workstreamReopenResult = workstreamResult
