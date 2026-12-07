import type {
  RpcEnvelopeMeta,
  RpcMethod,
  RpcRegistry,
  RpcRequest,
  RpcResponse,
  RpcStreamingMethod
} from './core'
import { errorResponse, mapRuntimeError } from './errors'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { orchestrationMigrationFence } from './orchestration-contract-fence'
import { runtimeSourceFence } from './runtime-source-admission'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import { mapDispatcherError } from './dispatcher-error-response'
import { parseRpcRequestParams } from './dispatcher-request-parsing'
import {
  denyRpcMethodForCaller,
  OWNER_RPC_CALLER_SCOPE,
  type RpcCallerScope
} from './rpc-caller-scope'
import { gatePublicContract } from './public-contract-gate'
import { refuseAvatarBoundary } from './avatar-input-boundary'
import { PublicRpcError } from './public-rpc-error'
import {
  needsBoundaryCallerResolution,
  needsOrchestrationCallerResolution,
  resolveBoundaryCaller,
  resolveOrchestrationSessionCaller,
  type ResolvedOrchestrationRequest
} from './orchestration-session-caller'

type RpcRequestAdmissionDeps = {
  runtime: QuirkyRuntimeService
  registry: RpcRegistry
  meta: RpcEnvelopeMeta
  pinnedCallerScope?: RpcCallerScope
}

// Why: both transports must reject and resolve a request in the same order before any handler runs.
export function admitRpcRequest<M extends RpcMethod | RpcStreamingMethod>(
  { runtime, registry, meta, pinnedCallerScope }: RpcRequestAdmissionDeps,
  rawRequest: RpcRequest,
  options: RpcDispatchStreamingOptions | undefined,
  isTransportSupported: (method: RpcMethod | RpcStreamingMethod) => method is M
) {
  const reject = (rejected: RpcResponse) => ({ rejected })
  const method = registry.get(rawRequest.method)
  const callerScope = pinnedCallerScope ?? options?.callerScope ?? OWNER_RPC_CALLER_SCOPE
  const denial = denyRpcMethodForCaller(callerScope, rawRequest.method, method?.permission)
  if (denial) {
    return reject(errorResponse(rawRequest.id, meta, 'forbidden', denial))
  }
  const avatarRefusal = refuseAvatarBoundary(rawRequest, options)
  if (avatarRefusal) {
    return reject(errorResponse(rawRequest.id, meta, 'caller_not_allowed', avatarRefusal))
  }
  if (!method) {
    return reject(
      errorResponse(rawRequest.id, meta, 'method_not_found', `Unknown method: ${rawRequest.method}`)
    )
  }
  const sourceFence = runtimeSourceFence(rawRequest, meta)
  if (sourceFence) {
    return reject(sourceFence)
  }
  const migrationFence = orchestrationMigrationFence(rawRequest, meta)
  if (migrationFence) {
    return reject(migrationFence)
  }

  const admitResolved = (
    { request, caller }: ResolvedOrchestrationRequest,
    boundaryOnly = false
  ) => {
    const parsedParams = parseRpcRequestParams(request, method, meta)
    if (parsedParams.error) {
      return reject(parsedParams.error)
    }
    if (!isTransportSupported(method)) {
      return reject(
        errorResponse(
          request.id,
          meta,
          'method_not_supported',
          `Method ${request.method} requires a streaming transport`
        )
      )
    }
    // a boundary-only caller reaches the gate, never the method's own context
    const admitted = {
      method,
      request,
      caller: boundaryOnly ? undefined : caller,
      params: parsedParams.value
    }
    const gated = gatePublicContract({
      runtime,
      method,
      request,
      params: parsedParams.value,
      callerScope,
      options,
      orchestrationCaller: caller
    })
    return gated
      ? gated.then(
          (gatedMethod) => ({ ...admitted, method: gatedMethod }),
          (error: unknown) =>
            reject(
              error instanceof PublicRpcError
                ? mapRuntimeError(request.id, meta, error)
                : mapDispatcherError(request, meta, error)
            )
        )
      : admitted
  }
  // Why: before params parse and the unary/streaming split, so both branches see one caller.
  if (needsOrchestrationCallerResolution(rawRequest)) {
    return resolveOrchestrationSessionCaller(runtime, rawRequest, options).then(
      (resolved) => admitResolved(resolved),
      (error) => reject(mapDispatcherError(rawRequest, meta, error))
    )
  }
  return needsBoundaryCallerResolution(rawRequest)
    ? resolveBoundaryCaller(runtime, rawRequest, options).then(
        (caller) => admitResolved({ request: rawRequest, caller }, true),
        (error) => reject(mapDispatcherError(rawRequest, meta, error))
      )
    : admitResolved({ request: rawRequest })
}
