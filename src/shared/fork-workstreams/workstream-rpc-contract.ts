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
import {
  PIPELINE_STARTER_VALUES,
  STAGE_SESSION_ROLE_VALUES,
  memberGateCheckResultSchema,
  peerGateCheckSpecInputSchema,
  peerMemberStateSchema,
  pipelineDefinitionInputSchema,
  lensReportSchema,
  pipelineLibraryEntrySchema,
  rulingSchema,
  stageSessionBindingSchema,
  stageViewSchema
} from './workstream-pipeline-schema'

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

/** Gated on `workstream-pipelines.v1` (peer methods on `workstream-pipelines-peer-gate.v1`). */
export const WORKSTREAM_PIPELINE_RPC_METHODS = [
  'pipeline.list',
  'pipeline.stageSkills',
  'pipeline.get',
  'pipeline.saveYaml',
  'pipeline.saveDefinition',
  'pipeline.create',
  'workstream.pipelineApply',
  'workstream.pipelineSwitch',
  'workstream.stageShow',
  'workstream.stageLaunch',
  'workstream.stageAdvance',
  'workstream.stageSkipRequest',
  'workstream.stageVerdict',
  'workstream.stageHandoff',
  'pipeline.runGateCheck',
  'pipeline.readMemberState'
] as const

export * from './one-off-run-contract'

/** Gated on `workstream-one-off-runs.v1`; kept out of WORKSTREAM_RPC_METHODS and the mobile lists. */
export const WORKSTREAM_ONE_OFF_RPC_METHODS = [
  'workstream.oneOffPreflight',
  'workstream.oneOffStart',
  'workstream.oneOffStop',
  'workstream.oneOffList'
] as const

export type WorkstreamOneOffRpcMethod = (typeof WORKSTREAM_ONE_OFF_RPC_METHODS)[number]

export type WorkstreamPipelineRpcMethod = (typeof WORKSTREAM_PIPELINE_RPC_METHODS)[number]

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
  'summary_invalid',
  'pipeline_not_found',
  'pipeline_invalid',
  'pipeline_already_exists',
  'pipeline_not_active',
  'stage_not_found',
  'stage_not_open',
  'stage_gate_in_progress',
  'round_cap_reached',
  'round_check_required',
  'relaunches_exhausted',
  'verdict_from_author',
  'member_commit_first',
  'member_busy',
  'member_gate_running',
  'stage_outputs_missing',
  'stage_required_skip'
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
  orchestratorLaunchOverrides: AgentLaunchOptionSelectionParam.optional(),
  pipelineId: z.string().nullable().optional(),
  anchorRepoId: z.string().nullable().optional()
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

const pipelineEntryResult = z.object({ pipeline: pipelineLibraryEntrySchema })

export const pipelineListParams = z.object({}).strict()
export const pipelineListResult = z.object({ pipelines: z.array(pipelineLibraryEntrySchema) })

export const pipelineStageSkillsParams = z.object({}).strict()
export const pipelineStageSkillsResult = z.object({ skills: z.array(z.string()) })

export const pipelineGetParams = z.object({ id: z.string().min(1) })
export const pipelineGetResult = pipelineEntryResult

export const pipelineSaveYamlParams = z.object({ id: z.string().min(1), rawYaml: z.string() })
export const pipelineSaveYamlResult = pipelineEntryResult

export const pipelineSaveDefinitionParams = z.object({
  id: z.string().min(1),
  definition: pipelineDefinitionInputSchema
})
export const pipelineSaveDefinitionResult = pipelineEntryResult

export const pipelineCreateParams = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  starter: z.enum(PIPELINE_STARTER_VALUES)
})
export const pipelineCreateResult = pipelineEntryResult

export const workstreamPipelineApplyParams = z.object({
  id: z.string(),
  pipelineId: z.string().min(1),
  startStageId: z.string().optional()
})
export const workstreamPipelineApplyResult = workstreamResult

export const workstreamPipelineSwitchParams = z.object({
  id: z.string(),
  pipelineId: z.string().min(1),
  startStageId: z.string().min(1)
})
export const workstreamPipelineSwitchResult = workstreamResult

export const workstreamStageShowParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional()
})
export const workstreamStageShowResult = z.object({ stage: stageViewSchema })

export const workstreamStageLaunchParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  role: z.enum(STAGE_SESSION_ROLE_VALUES),
  memberWorkspaceKey: workspaceKeyParam.optional(),
  memberHostId: z.string().optional(),
  brief: z.string(),
  relaunch: z.boolean().optional()
})
export const workstreamStageLaunchResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    workstream: workstreamSchema,
    binding: stageSessionBindingSchema
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['missing-skill', 'no-agent-fits']),
    workstream: workstreamSchema,
    decision: decisionSchema
  })
])

export const workstreamStageAdvanceParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional()
})
export const workstreamStageAdvanceResult = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('passed'),
    workstream: workstreamSchema,
    gateResults: z.array(memberGateCheckResultSchema).optional()
  }),
  z.object({
    outcome: z.literal('needs-decision'),
    workstream: workstreamSchema,
    decision: decisionSchema,
    gateResults: z.array(memberGateCheckResultSchema).optional()
  }),
  z.object({
    outcome: z.literal('missing-outputs'),
    workstream: workstreamSchema,
    missingOutputs: z.array(z.object({ key: z.string(), path: z.string() }))
  }),
  z.object({
    outcome: z.literal('gate-failed'),
    workstream: workstreamSchema,
    gateResults: z.array(memberGateCheckResultSchema),
    decision: decisionSchema.optional()
  })
])

export const workstreamStageSkipRequestParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  reason: z.string()
})
export const workstreamStageSkipRequestResult = z.object({
  workstream: workstreamSchema,
  decision: decisionSchema.optional()
})

export const workstreamStageVerdictParams = z
  .object({
    id: optionalIdParam,
    stageId: z.string().optional(),
    verdict: z.enum(['pass', 'fail']),
    summary: z.string(),
    findingKeys: z.array(z.string()),
    relayedFrom: z.string().optional()
  })
  .refine((value) => value.verdict !== 'fail' || value.findingKeys.length > 0, {
    message: 'findingKeys must be non-empty when verdict is fail',
    path: ['findingKeys']
  })
export const workstreamStageVerdictResult = workstreamResult

export const workstreamStageHandoffParams = z.object({
  id: optionalIdParam,
  stageId: z.string().optional(),
  note: z.string(),
  outputs: z.record(z.string(), z.string()).optional(),
  testCommand: z.string().optional(),
  testFile: z.string().optional()
})
export const workstreamStageHandoffResult = workstreamResult

export const pipelineRunGateCheckParams = z.object({
  workspaceKey: workspaceKeyParam,
  check: peerGateCheckSpecInputSchema
})
export const pipelineRunGateCheckResult = memberGateCheckResultSchema

export const pipelineReadMemberStateParams = z.object({
  workspaceKey: workspaceKeyParam,
  base: z.string().optional()
})
export const pipelineReadMemberStateResult = peerMemberStateSchema

export const STAGE_TASK_ACTION_VALUES = ['widen', 'redispatch', 'drop', 'stop'] as const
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
