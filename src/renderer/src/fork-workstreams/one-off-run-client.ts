import { parseExecutionHostId } from '../../../shared/execution-host'
import type {
  WorkstreamOneOffListParams,
  WorkstreamOneOffListResult,
  WorkstreamOneOffPreflightParams,
  WorkstreamOneOffPreflightResult,
  WorkstreamOneOffStartParams,
  WorkstreamOneOffStartResult,
  WorkstreamOneOffStopParams,
  WorkstreamOneOffStopResult
} from '../../../shared/fork-workstreams/one-off-run-contract'
import type { WorkstreamOneOffRpcMethod } from '../../../shared/fork-workstreams/workstream-rpc-contract'
import type { WorkstreamsBridge } from '../../../shared/fork-workstreams/workstreams-bridge-contract'
import { callRuntimeRpc } from '../runtime/runtime-rpc-client'
import { getWorkstreamsBridge } from './workstreams-bridge-access'

export type OneOffRunHostTarget = { environmentId: string | null }

type OneOffRunCalls = {
  'workstream.oneOffPreflight': {
    params: WorkstreamOneOffPreflightParams
    result: WorkstreamOneOffPreflightResult
  }
  'workstream.oneOffStart': {
    params: WorkstreamOneOffStartParams
    result: WorkstreamOneOffStartResult
  }
  'workstream.oneOffStop': {
    params: WorkstreamOneOffStopParams
    result: WorkstreamOneOffStopResult
  }
  'workstream.oneOffList': {
    params: WorkstreamOneOffListParams
    result: WorkstreamOneOffListResult
  }
}

/** The environment that owns a remote host's worktrees; null for the local host. */
export function oneOffEnvironmentIdForHost(hostId: string | null | undefined): string | null {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

const LOCAL_CALLS: {
  [M in WorkstreamOneOffRpcMethod]: (
    bridge: WorkstreamsBridge,
    params: OneOffRunCalls[M]['params']
  ) => Promise<OneOffRunCalls[M]['result']>
} = {
  'workstream.oneOffPreflight': (bridge, params) => bridge.oneOffPreflight(params),
  'workstream.oneOffStart': (bridge, params) => bridge.oneOffStart(params),
  'workstream.oneOffStop': (bridge, params) => bridge.oneOffStop(params),
  'workstream.oneOffList': (bridge, params) => bridge.oneOffList(params)
}

/** Routes a one-off call to the local preload bridge, or to the owning remote environment. */
export async function callOneOffRun<M extends WorkstreamOneOffRpcMethod>(
  target: OneOffRunHostTarget,
  method: M,
  params: OneOffRunCalls[M]['params']
): Promise<OneOffRunCalls[M]['result']> {
  if (target.environmentId === null) {
    const bridge = getWorkstreamsBridge()
    if (bridge === null) {
      throw new Error('The workstreams bridge is unavailable')
    }
    return LOCAL_CALLS[method](bridge, params)
  }
  return callRuntimeRpc<OneOffRunCalls[M]['result']>(
    { kind: 'environment', environmentId: target.environmentId },
    method,
    params
  )
}
