import { pipelineScopedWorkerOpParams } from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import {
  executeScopedWorkerOp,
  type ScopedWorkerPeerDeps
} from '../../../../fork-workstreams/scoped-worker-peer'
import type { RuntimeConstructionServices } from '../../../construction/runtime-construction-services'
import { defineMethod } from '../../core'
import { PublicRpcError } from '../../public-rpc-error'
import { assertPeerGateCaller } from './pipelines'

const scopedWorkerPeerMap = new WeakMap<RuntimeConstructionServices, ScopedWorkerPeerDeps>()

export function bindScopedWorkerPeer(
  runtime: RuntimeConstructionServices,
  deps: ScopedWorkerPeerDeps
): void {
  scopedWorkerPeerMap.set(runtime, deps)
}

function requireScopedWorkerPeer(runtime: RuntimeConstructionServices): ScopedWorkerPeerDeps {
  const deps = scopedWorkerPeerMap.get(runtime)
  if (!deps) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'Workstream pipelines are unavailable on this runtime.'
    )
  }
  return deps
}

/** Gated on `workstream-pipelines-peer-tasks.v1`; accepted only from a paired non-mobile runtime. */
export const SCOPED_WORKER_PEER_METHODS = [
  defineMethod({
    name: 'pipeline.scopedWorkerOp',
    permission: 'workspace',
    params: pipelineScopedWorkerOpParams,
    handler: async (params, context) => {
      assertPeerGateCaller(context)
      return await executeScopedWorkerOp(requireScopedWorkerPeer(context.runtime), params)
    }
  })
]
