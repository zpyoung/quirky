import type {
  WorkstreamOneOffListParams,
  WorkstreamOneOffListResult,
  WorkstreamOneOffPreflightParams,
  WorkstreamOneOffPreflightResult,
  WorkstreamOneOffStartParams,
  WorkstreamOneOffStartResult,
  WorkstreamOneOffStopParams,
  WorkstreamOneOffStopResult
} from './one-off-run-contract'
import type {
  PipelineCreateParams,
  PipelineCreateResult,
  PipelineGetParams,
  PipelineGetResult,
  PipelineListParams,
  PipelineListResult,
  PipelineSaveDefinitionParams,
  PipelineSaveDefinitionResult,
  PipelineSaveYamlParams,
  PipelineSaveYamlResult,
  PipelineStageSkillsResult,
  StageAdvanceResult,
  WorkstreamPipelineApplyParams,
  WorkstreamPipelineSwitchParams,
  WorkstreamStageAdvanceParams,
  WorkstreamStageShowParams,
  WorkstreamStageShowResult,
  WorkstreamStageSkipRequestParams,
  WorkstreamStageSkipRequestResult
} from './workstream-pipeline-types'
import type {
  ClosePreview,
  WorkstreamCloseCommitParams,
  WorkstreamCreateParams,
  WorkstreamDecisionAnswerParams,
  WorkstreamDecisionListParams,
  WorkstreamDecisionListResult,
  WorkstreamDecisionReopenParams,
  WorkstreamDecisionResult,
  WorkstreamEscalationAnswerParams,
  WorkstreamGetParams,
  WorkstreamGetResult,
  WorkstreamIdParams,
  WorkstreamListParams,
  WorkstreamListResult,
  WorkstreamMemberParams,
  WorkstreamMutationResult,
  WorkstreamReadDocParams,
  WorkstreamReadDocResult,
  WorkstreamRuleAddParams,
  WorkstreamRuleAddResult,
  WorkstreamRuleRemoveParams,
  WorkstreamSetLiaisonEnabledParams,
  WorkstreamSummaryMarkSeenParams,
  WorkstreamTodoAddParams,
  WorkstreamTodoReorderParams,
  WorkstreamTodoUpdateParams,
  WorkstreamUpdateSettingsParams
} from './workstream-types'

export type WorkstreamStageVetoParams = { id: string; findingId: string }

export const WORKSTREAMS_CHANGED_CHANNEL = 'workstreams:changed'
export const PIPELINES_CHANGED_CHANNEL = 'pipelines:changed'

/** Renderer-facing preload surface; each call takes and returns the matching RPC shape. */
export type WorkstreamsBridge = {
  list: (params: WorkstreamListParams) => Promise<WorkstreamListResult>
  get: (params: WorkstreamGetParams) => Promise<WorkstreamGetResult>
  readDoc: (params: WorkstreamReadDocParams) => Promise<WorkstreamReadDocResult>
  create: (params: WorkstreamCreateParams) => Promise<WorkstreamMutationResult>
  updateSettings: (params: WorkstreamUpdateSettingsParams) => Promise<WorkstreamMutationResult>
  attachMember: (params: WorkstreamMemberParams) => Promise<WorkstreamMutationResult>
  detachMember: (params: WorkstreamMemberParams) => Promise<WorkstreamMutationResult>
  todoAdd: (params: WorkstreamTodoAddParams) => Promise<WorkstreamMutationResult>
  todoUpdate: (params: WorkstreamTodoUpdateParams) => Promise<WorkstreamMutationResult>
  todoReorder: (params: WorkstreamTodoReorderParams) => Promise<WorkstreamMutationResult>
  closePreview: (params: WorkstreamIdParams) => Promise<ClosePreview>
  closeCommit: (params: WorkstreamCloseCommitParams) => Promise<WorkstreamMutationResult>
  reopen: (params: WorkstreamIdParams) => Promise<WorkstreamMutationResult>
  escalationAnswer: (params: WorkstreamEscalationAnswerParams) => Promise<void>
  decisionList: (params: WorkstreamDecisionListParams) => Promise<WorkstreamDecisionListResult>
  decisionAnswer: (params: WorkstreamDecisionAnswerParams) => Promise<WorkstreamDecisionResult>
  decisionReopen: (params: WorkstreamDecisionReopenParams) => Promise<WorkstreamDecisionResult>
  ruleAdd: (params: WorkstreamRuleAddParams) => Promise<WorkstreamRuleAddResult>
  ruleRemove: (params: WorkstreamRuleRemoveParams) => Promise<void>
  setLiaisonEnabled: (
    params: WorkstreamSetLiaisonEnabledParams
  ) => Promise<WorkstreamMutationResult>
  summaryMarkSeen: (params: WorkstreamSummaryMarkSeenParams) => Promise<WorkstreamMutationResult>
  onChanged: (callback: (event: { id: string }) => void) => () => void
  pipelineList: (params?: PipelineListParams) => Promise<PipelineListResult>
  pipelineStageSkills: () => Promise<PipelineStageSkillsResult>
  pipelineGet: (params: PipelineGetParams) => Promise<PipelineGetResult>
  pipelineSaveYaml: (params: PipelineSaveYamlParams) => Promise<PipelineSaveYamlResult>
  pipelineSaveDefinition: (
    params: PipelineSaveDefinitionParams
  ) => Promise<PipelineSaveDefinitionResult>
  pipelineCreate: (params: PipelineCreateParams) => Promise<PipelineCreateResult>
  pipelineApply: (params: WorkstreamPipelineApplyParams) => Promise<WorkstreamMutationResult>
  pipelineSwitch: (params: WorkstreamPipelineSwitchParams) => Promise<WorkstreamMutationResult>
  stageShow: (params: WorkstreamStageShowParams) => Promise<WorkstreamStageShowResult>
  stageAdvance: (params: WorkstreamStageAdvanceParams) => Promise<StageAdvanceResult>
  stageSkipRequest: (
    params: WorkstreamStageSkipRequestParams
  ) => Promise<WorkstreamStageSkipRequestResult>
  stageVeto: (params: WorkstreamStageVetoParams) => Promise<WorkstreamMutationResult>
  onPipelinesChanged: (callback: () => void) => () => void
  oneOffPreflight: (
    params: WorkstreamOneOffPreflightParams
  ) => Promise<WorkstreamOneOffPreflightResult>
  oneOffStart: (params: WorkstreamOneOffStartParams) => Promise<WorkstreamOneOffStartResult>
  oneOffStop: (params: WorkstreamOneOffStopParams) => Promise<WorkstreamOneOffStopResult>
  oneOffList: (params: WorkstreamOneOffListParams) => Promise<WorkstreamOneOffListResult>
}
