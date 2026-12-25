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
import type { RpcMethodPermission } from './rpc-method-permission'
import { resolveRpcCallerIdentity } from './rpc-caller-identity'
import { gatePublicContract } from './public-contract-gate'
import { refuseAvatarBoundary } from './avatar-input-boundary'
import { refuseLimitedChatRequest } from './limited-chat-request-boundary'
import { PublicRpcError } from './public-rpc-error'
import {
  needsOrchestrationCallerResolution,
  resolveOrchestrationSessionCaller,
  type ResolvedOrchestrationRequest
} from './orchestration-session-caller'

type RpcRequestAdmissionDeps = {
  runtime: QuirkyRuntimeService
  registry: RpcRegistry
  meta: RpcEnvelopeMeta
  pinnedCallerScope?: RpcCallerScope
}

/** The owner scope also covers the CLI, so a window-only method asks who the transport named. */
function denyOutsideOwnWindow(
  methodName: string,
  permission: RpcMethodPermission | undefined,
  options: RpcDispatchStreamingOptions | undefined
): string | null {
  return permission === 'own-window' && resolveRpcCallerIdentity(options)?.kind !== 'desktop'
    ? `Method '${methodName}' is available only to this computer's own Quirky window`
    : null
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
  const denial =
    denyRpcMethodForCaller(callerScope, rawRequest.method, method?.permission) ??
    denyOutsideOwnWindow(rawRequest.method, method?.permission, options)
  if (denial) {
    return reject(errorResponse(rawRequest.id, meta, 'forbidden', denial))
  }
  const callerRefusal =
    refuseAvatarBoundary(rawRequest, options) ?? refuseLimitedChatRequest(rawRequest)
  if (callerRefusal) {
    return reject(errorResponse(rawRequest.id, meta, 'caller_not_allowed', callerRefusal))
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

  const admitResolved = ({ request, caller }: ResolvedOrchestrationRequest) => {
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
    const admitted = {
      method,
      request,
      caller,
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
      admitResolved,
      (error) => reject(mapDispatcherError(rawRequest, meta, error))
    )
  }
  return admitResolved({ request: rawRequest })
}
