import type {
  ClosePreview,
  WorkstreamCloseCommitParams,
  WorkstreamDecisionAnswerParams,
  WorkstreamDecisionReopenParams,
  WorkstreamDecisionResult,
  WorkstreamIdParams,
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
import type { WorkstreamRpcMethod } from '../../../shared/fork-workstreams/workstream-rpc-contract'
import type { WorkstreamsBridge } from '../../../shared/fork-workstreams/workstreams-bridge-contract'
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
  updateSettings: { params: WorkstreamUpdateSettingsParams; result: WorkstreamMutationResult }
  closePreview: { params: WorkstreamIdParams; result: ClosePreview }
  closeCommit: { params: WorkstreamCloseCommitParams; result: WorkstreamMutationResult }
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
  updateSettings: 'workstream.updateSettings',
  closePreview: 'workstream.closePreview',
  closeCommit: 'workstream.closeCommit'
} as const satisfies Record<WorkstreamMutationMethod, WorkstreamRpcMethod>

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
  updateSettings: (bridge, params) => bridge.updateSettings(params),
  closePreview: (bridge, params) => bridge.closePreview(params),
  closeCommit: (bridge, params) => bridge.closeCommit(params)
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
  params: WorkstreamMutationParams<M>
): Promise<WorkstreamMutationResultOf<M>> {
  if (ownerEnvironmentId !== null) {
    return callRuntimeRpc<WorkstreamMutationResultOf<M>>(
      { kind: 'environment', environmentId: ownerEnvironmentId },
      RPC_METHOD_BY_MUTATION[method],
      params
    )
  }
  if (!bridge) {
    return Promise.reject(new WorkstreamBridgeUnavailableError())
  }
  return LOCAL_MUTATION_CALLERS[method](bridge, params)
}
