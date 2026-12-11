import type {
  ClosePreview,
  WorkstreamClosePreviewParams,
  WorkstreamCloseReviewedParams,
  WorkstreamDecisionAnswerParams,
  WorkstreamDecisionReopenParams,
  WorkstreamDecisionResult,
  WorkstreamMutationResult,
  WorkstreamRuleAddParams,
  WorkstreamRuleAddResult,
  WorkstreamRuleRemoveParams,
  WorkstreamSetLiaisonEnabledParams,
  WorkstreamSummaryMarkSeenParams,
  WorkstreamTodoAddParams,
  WorkstreamTodoUpdateParams,
  WorkstreamUpdateSettingsParams
} from '../../../shared/fork-workstreams/workstream-types'
import type {
  StageAdvanceResult,
  WorkstreamPipelineApplyParams,
  WorkstreamPipelineSwitchParams,
  WorkstreamStageAdvanceParams,
  WorkstreamStageSkipRequestParams,
  WorkstreamStageSkipRequestResult
} from '../../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  WorkstreamPipelineRpcMethod,
  WorkstreamRpcMethod
} from '../../../shared/fork-workstreams/workstream-rpc-contract'
import type { WorkstreamsBridge } from '../../../shared/fork-workstreams/workstreams-bridge-contract'
import {
  WORKSTREAM_CLOSE_PREVIEW_TIMEOUT_MS,
  workstreamCloseTimeoutMs
} from '../../../shared/fork-workstreams/close-workstream-selection'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'

/** Params and result of each owner-routed call, identical on the bridge and on the wire. */
export type WorkstreamMutationShapes = {
  setLiaisonEnabled: {
    params: WorkstreamSetLiaisonEnabledParams
    result: WorkstreamMutationResult
  }
  decisionAnswer: { params: WorkstreamDecisionAnswerParams; result: WorkstreamDecisionResult }
  decisionReopen: { params: WorkstreamDecisionReopenParams; result: WorkstreamDecisionResult }
  ruleAdd: { params: WorkstreamRuleAddParams; result: WorkstreamRuleAddResult }
  ruleRemove: { params: WorkstreamRuleRemoveParams; result: void }
  todoAdd: { params: WorkstreamTodoAddParams; result: WorkstreamMutationResult }
  todoUpdate: { params: WorkstreamTodoUpdateParams; result: WorkstreamMutationResult }
  summaryMarkSeen: { params: WorkstreamSummaryMarkSeenParams; result: WorkstreamMutationResult }
  pipelineApply: { params: WorkstreamPipelineApplyParams; result: WorkstreamMutationResult }
  pipelineSwitch: { params: WorkstreamPipelineSwitchParams; result: WorkstreamMutationResult }
  stageAdvance: { params: WorkstreamStageAdvanceParams; result: StageAdvanceResult }
  stageSkipRequest: {
    params: WorkstreamStageSkipRequestParams
    result: WorkstreamStageSkipRequestResult
  }
  updateSettings: { params: WorkstreamUpdateSettingsParams; result: WorkstreamMutationResult }
  closePreview: { params: WorkstreamClosePreviewParams; result: ClosePreview }
  closeReviewed: { params: WorkstreamCloseReviewedParams; result: WorkstreamMutationResult }
}

export type WorkstreamMutationMethod = keyof WorkstreamMutationShapes

export type WorkstreamMutationParams<M extends WorkstreamMutationMethod> =
  WorkstreamMutationShapes[M]['params']

export type WorkstreamMutationResultOf<M extends WorkstreamMutationMethod> =
  WorkstreamMutationShapes[M]['result']

const RPC_METHOD_BY_MUTATION = {
  setLiaisonEnabled: 'workstream.setLiaisonEnabled',
  decisionAnswer: 'workstream.decisionAnswer',
  decisionReopen: 'workstream.decisionReopen',
  ruleAdd: 'workstream.ruleAdd',
  ruleRemove: 'workstream.ruleRemove',
  todoAdd: 'workstream.todoAdd',
  todoUpdate: 'workstream.todoUpdate',
  summaryMarkSeen: 'workstream.summaryMarkSeen',
  pipelineApply: 'workstream.pipelineApply',
  pipelineSwitch: 'workstream.pipelineSwitch',
  stageAdvance: 'workstream.stageAdvance',
  stageSkipRequest: 'workstream.stageSkipRequest',
  updateSettings: 'workstream.updateSettings',
  closePreview: 'workstream.closePreview',
  closeReviewed: 'workstream.closeReviewed'
} as const satisfies Record<
  WorkstreamMutationMethod,
  WorkstreamRpcMethod | WorkstreamPipelineRpcMethod
>

/** Paired-host reply budgets for calls that outlast the remote default, keyed by method. */
const REMOTE_REPLY_TIMEOUT_MS: {
  [M in WorkstreamMutationMethod]?: (params: WorkstreamMutationParams<M>) => number
} = {
  closePreview: () => WORKSTREAM_CLOSE_PREVIEW_TIMEOUT_MS,
  closeReviewed: (params) => workstreamCloseTimeoutMs(params.removeWorkspaceKeys.length)
}

const LOCAL_MUTATION_CALLERS: {
  [M in WorkstreamMutationMethod]: (
    bridge: WorkstreamsBridge,
    params: WorkstreamMutationParams<M>
  ) => Promise<WorkstreamMutationResultOf<M>>
} = {
  setLiaisonEnabled: (bridge, params) => bridge.setLiaisonEnabled(params),
  decisionAnswer: (bridge, params) => bridge.decisionAnswer(params),
  decisionReopen: (bridge, params) => bridge.decisionReopen(params),
  ruleAdd: (bridge, params) => bridge.ruleAdd(params),
  ruleRemove: (bridge, params) => bridge.ruleRemove(params),
  todoAdd: (bridge, params) => bridge.todoAdd(params),
  todoUpdate: (bridge, params) => bridge.todoUpdate(params),
  summaryMarkSeen: (bridge, params) => bridge.summaryMarkSeen(params),
  pipelineApply: (bridge, params) => bridge.pipelineApply(params),
  pipelineSwitch: (bridge, params) => bridge.pipelineSwitch(params),
  stageAdvance: (bridge, params) => bridge.stageAdvance(params),
  stageSkipRequest: (bridge, params) => bridge.stageSkipRequest(params),
  updateSettings: (bridge, params) => bridge.updateSettings(params),
  closePreview: (bridge, params) => bridge.closePreview(params),
  closeReviewed: (bridge, params) => bridge.closeReviewed(params)
}

/** This window has no preload workstreams bridge to carry a mutation for a locally owned record. */
export class WorkstreamBridgeUnavailableError extends Error {
  constructor() {
    super('The workstreams bridge is unavailable')
    this.name = 'WorkstreamBridgeUnavailableError'
  }
}

/**
 * Sends one mutation to the host that owns the record: the paired runtime host when
 * `ownerEnvironmentId` is set, otherwise this host through the preload bridge.
 */
export function dispatchWorkstreamMutation<M extends WorkstreamMutationMethod>(
  ownerEnvironmentId: string | null,
  bridge: WorkstreamsBridge | null,
  method: M,
  params: WorkstreamMutationParams<M>,
  ownerFence?: {
    expectedEnvironmentRuntimeId?: string
    expectedEnvironmentPairingRevision?: number
    beforeSend?: () => void
  }
): Promise<WorkstreamMutationResultOf<M>> {
  if (ownerEnvironmentId !== null) {
    const target = { kind: 'environment', environmentId: ownerEnvironmentId } as const
    const rpcMethod = RPC_METHOD_BY_MUTATION[method]
    const timeoutMs = REMOTE_REPLY_TIMEOUT_MS[method]?.(params)
    return timeoutMs === undefined && ownerFence === undefined
      ? callRuntimeRpc<WorkstreamMutationResultOf<M>>(target, rpcMethod, params)
      : callRuntimeRpc<WorkstreamMutationResultOf<M>>(target, rpcMethod, params, {
          ...ownerFence,
          timeoutMs
        })
  }
  if (!bridge) {
    return Promise.reject(new WorkstreamBridgeUnavailableError())
  }
  ownerFence?.beforeSend?.()
  return LOCAL_MUTATION_CALLERS[method](bridge, params)
}
