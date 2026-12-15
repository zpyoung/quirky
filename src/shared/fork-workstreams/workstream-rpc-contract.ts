import { AgentLaunchOptionSelectionParam } from '../rpc-contract/agent-launch-option-selection'
import { z } from 'zod'
import { ruleScopeSchema } from '../avatar/avatar-schema'
import type { WorkspaceKey } from '../folder-workspace-types'
import { isWorkspaceKey } from '../workspace-scope'
import {
  decisionSchema,
  standingRuleSchema,
  DECISION_FLOOR_VALUES,
  DECISION_STATE_VALUES
} from './workstream-decision-schema'
import { LIAISON_SUMMARY_CALLER_REASON_VALUES } from './liaison-summary-schema'
import {
  closePreviewSchema,
  trackerRefSchema,
  workerCapSchema,
  workstreamSchema,
  workstreamSummarySchema
} from './workstream-schema'

/** Gated on `workstream-liaison.v1`. */
export const WORKSTREAM_LIAISON_RPC_METHODS = [
  'workstream.decisionRequest',
  'workstream.decisionSettle',
  'workstream.decisionPass',
  'workstream.decisionAnswer',
  'workstream.decisionReopen',
  'workstream.decisionList',
  'workstream.report',
  'workstream.directive',
  'workstream.ruleAdd',
  'workstream.ruleRemove',
  'workstream.setLiaisonEnabled',
  'workstream.summarySet',
  'workstream.summaryMarkSeen'
] as const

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
  'workstream.reopen',
  ...WORKSTREAM_LIAISON_RPC_METHODS
] as const

export type WorkstreamRpcMethod = (typeof WORKSTREAM_RPC_METHODS)[number]

export const WORKSTREAM_LIAISON_MOBILE_RPC_METHODS = [
  'workstream.decisionAnswer',
  'workstream.decisionReopen',
  'workstream.summaryMarkSeen'
] as const

/** The subset a paired phone may call. */
export const WORKSTREAM_MOBILE_RPC_METHODS = [
  'workstream.list',
  'workstream.get',
  'workstream.readDoc',
  'workstream.escalationAnswer',
  ...WORKSTREAM_LIAISON_MOBILE_RPC_METHODS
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
  'attachment_source_missing',
  'decision_not_found',
  'decision_state',
  'decision_on_floor',
  'precedent_not_allowed',
  'rule_not_found',
  'caller_not_allowed',
  'liaison_not_enabled',
  'liaison_cannot_start_workers',
  'summary_invalid'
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
  liveWorkerCount: z.number().int().min(0),
  stalledWorkers: z
    .array(
      z.object({
        dispatchId: z.string(),
        paneKey: z.string().nullable(),
        sessionId: z.string().optional(),
        quietMinutes: z.number().int().min(0),
        handle: z.string().nullable()
      })
    )
    .optional()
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
  orchestratorModel: z.string().optional(),
  orchestratorLaunchOverrides: AgentLaunchOptionSelectionParam.optional()
})
export const workstreamCreateResult = workstreamResult

export const workstreamUpdateSettingsParams = z.object({
  id: z.string(),
  workerCap: workerCapSchema.optional(),
  defaultWorkerAgent: z.string().optional(),
  /** Only the user may set these, from the app; any agent caller is refused. */
  autoApproveWorkerStarts: z.boolean().optional(),
  markReadyAfterQa: z.boolean().optional()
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
  ),
  floor: z.enum(DECISION_FLOOR_VALUES).optional()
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

const liaisonRefsParam = z
  .object({
    todoIds: z.array(z.string()).optional(),
    workerSessionIds: z.array(z.string()).optional()
  })
  .optional()
const decisionOptionParam = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional()
})
const decisionResult = z.object({ decision: decisionSchema })

export const workstreamDecisionRequestParams = z.object({
  id: optionalIdParam,
  question: z.string(),
  options: z.array(decisionOptionParam),
  refs: liaisonRefsParam,
  floor: z.enum(DECISION_FLOOR_VALUES).optional(),
  workerSessionId: z.string().optional(),
  requestId: z.string().optional()
})
export const workstreamDecisionRequestResult = decisionResult

export const workstreamDecisionSettleParams = z.object({
  id: optionalIdParam,
  decisionId: z.string(),
  optionId: z.string().optional(),
  text: z.string().optional(),
  precedentId: z.string()
})
export const workstreamDecisionSettleResult = decisionResult

export const workstreamDecisionPassParams = z.object({
  id: optionalIdParam,
  decisionId: z.string(),
  question: z.string().optional(),
  options: z.array(decisionOptionParam).optional()
})
export const workstreamDecisionPassResult = decisionResult

export const workstreamDecisionAnswerParams = z.object({
  id: z.string(),
  decisionId: z.string(),
  optionId: z.string().optional(),
  text: z.string().optional()
})
export const workstreamDecisionAnswerResult = decisionResult
export const workstreamDecisionReopenParams = workstreamDecisionAnswerParams
export const workstreamDecisionReopenResult = decisionResult

export const workstreamDecisionListParams = z.object({
  id: optionalIdParam,
  state: z.enum(DECISION_STATE_VALUES).optional()
})
export const workstreamDecisionListResult = z.object({
  decisions: z.array(decisionSchema),
  rules: z.array(standingRuleSchema),
  avatarRules: z
    .array(z.looseObject({ id: z.string(), text: z.string(), scope: ruleScopeSchema }))
    .optional()
})

export const workstreamReportParams = z.object({
  id: optionalIdParam,
  text: z.string(),
  milestone: z.boolean().optional(),
  refs: liaisonRefsParam
})
export const workstreamReportResult = z.void()

export const workstreamDirectiveParams = z.object({
  id: optionalIdParam,
  text: z.string(),
  refs: liaisonRefsParam
})
export const workstreamDirectiveResult = z.void()

export const workstreamRuleAddParams = z.object({
  id: optionalIdParam,
  text: z.string(),
  fromDecisionId: z.string().optional()
})
export const workstreamRuleAddResult = z.object({ rule: standingRuleSchema })

export const workstreamRuleRemoveParams = z.object({ id: optionalIdParam, ruleId: z.string() })
export const workstreamRuleRemoveResult = z.void()

export const workstreamSetLiaisonEnabledParams = z.object({
  id: z.string(),
  enabled: z.boolean()
})
export const workstreamSetLiaisonEnabledResult = workstreamResult

export const workstreamSummarySetParams = z.object({
  id: optionalIdParam,
  whereThingsStand: z.string(),
  next: z.string(),
  risks: z.string().optional(),
  reason: z.enum(LIAISON_SUMMARY_CALLER_REASON_VALUES)
})
export const workstreamSummarySetResult = z.object({
  workstream: workstreamSchema,
  stored: z.boolean()
})

export const workstreamSummaryMarkSeenParams = z.object({
  id: z.string(),
  version: z.number().int().min(0)
})
export const workstreamSummaryMarkSeenResult = workstreamResult
