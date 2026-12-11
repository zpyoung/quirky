import { randomUUID } from 'node:crypto'
import { listEnvironments, resolveEnvironment } from '../../shared/runtime-environment-store'
import { toRuntimeExecutionHostId } from '../../shared/execution-host'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../ipc/runtime-environments/runtime-environment-manual-disconnect'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext, RpcResponse } from '../runtime/rpc/core'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatcher-stream-options'
import type { AvatarItemActionRunner } from './avatar-item-actions'
import { AvatarRpcCallError, isLocalAvatarHost, type AvatarRpcPort } from './avatar-rpc-port'

const RUNTIME_HOST_PREFIX = 'runtime:'

const dispatchers = new WeakMap<QuirkyRuntimeService, RpcDispatcher>()

function dispatcherFor(runtime: QuirkyRuntimeService): RpcDispatcher {
  let dispatcher = dispatchers.get(runtime)
  if (dispatcher === undefined) {
    dispatcher = new RpcDispatcher({ runtime })
    dispatchers.set(runtime, dispatcher)
  }
  return dispatcher
}

function environmentIdFor(hostId: string): string | null {
  return hostId.startsWith(RUNTIME_HOST_PREFIX)
    ? decodeURIComponent(hostId.slice(RUNTIME_HOST_PREFIX.length))
    : null
}

function unwrap(response: RpcResponse): unknown {
  if (response.ok) {
    return response.result
  }
  throw new AvatarRpcCallError(response.error.code, response.error.message, {
    data: response.error.data
  })
}

type AvatarRpcRouting = {
  runtime: QuirkyRuntimeService
  userDataPath: string
}

async function callRemote(
  routing: AvatarRpcRouting,
  hostId: string,
  method: string,
  params: unknown,
  pairingRevision?: number
): Promise<unknown> {
  const environmentId = environmentIdFor(hostId)
  if (environmentId === null) {
    throw new AvatarRpcCallError('host_not_paired', `${hostId} is not a paired runtime.`)
  }
  if (pairingRevision !== undefined && isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    throw new AvatarRpcCallError('host_unreachable', RUNTIME_MANUALLY_DISCONNECTED_MESSAGE, {
      unreachable: true
    })
  }
  let response: Awaited<ReturnType<typeof callRuntimeEnvironment>>
  try {
    response = await callRuntimeEnvironment(
      routing.userDataPath,
      environmentId,
      method,
      params,
      undefined,
      pairingRevision
    )
  } catch (error) {
    throw new AvatarRpcCallError(
      'host_unreachable',
      error instanceof Error ? error.message : String(error),
      { unreachable: true }
    )
  }
  if (response.ok) {
    return response.result
  }
  throw new AvatarRpcCallError(response.error.code, response.error.message, {
    data: response.error.data
  })
}

function pairedHostIds(userDataPath: string): string[] {
  try {
    return listEnvironments(userDataPath).map((environment) =>
      toRuntimeExecutionHostId(environment.id)
    )
  } catch {
    return []
  }
}

function localCaller(
  dispatcher: RpcDispatcher,
  method: string,
  params: unknown,
  transport: RpcDispatchStreamingOptions
): Promise<unknown> {
  return dispatcher
    .dispatch({ id: `avatar-${randomUUID()}`, authToken: '', method, params }, transport)
    .then(unwrap)
}

/**
 * The avatar's way to methods: this host's dispatcher with the `avatar` caller, which no transport
 * can stamp, or a saved paired runtime. `sessionId` is read per call so the caller always names
 * the session the gate admitted.
 */
export function createAvatarRpcPort(
  routing: AvatarRpcRouting & { sessionId: () => string | null }
): AvatarRpcPort {
  const dispatcher = dispatcherFor(routing.runtime)
  return {
    call: (hostId, method, params, pairingRevision) => {
      if (!isLocalAvatarHost(hostId)) {
        return callRemote(routing, hostId, method, params, pairingRevision)
      }
      const sessionId = routing.sessionId()
      if (sessionId === null) {
        return Promise.reject(
          new AvatarRpcCallError('caller_not_allowed', 'The avatar has no running session.')
        )
      }
      return localCaller(dispatcher, method, params, { caller: { kind: 'avatar', sessionId } })
    },
    isPairedHost: (hostId) => pairedHostIds(routing.userDataPath).includes(hostId),
    pairedHostIds: () => pairedHostIds(routing.userDataPath),
    pairedWorkspaceHost: (hostId) => {
      const id = environmentIdFor(hostId)
      if (id === null || isRuntimeEnvironmentManuallyDisconnected(id)) {
        return null
      }
      try {
        const environment = resolveEnvironment(routing.userDataPath, id)
        if (toRuntimeExecutionHostId(environment.id) !== hostId) {
          return null
        }
        const revision = environment.pairingRevision ?? environment.createdAt
        return { revision, replaced: revision !== environment.createdAt }
      } catch {
        return null
      }
    }
  }
}

/**
 * Runs your answer's action as you: on this host with your own transport identity, so user-only
 * methods see you; on a paired host through the saved environment.
 */
export function createUserItemActionRunner(
  routing: AvatarRpcRouting,
  context: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceId' | 'clientCapabilities'>
): AvatarItemActionRunner {
  const dispatcher = dispatcherFor(routing.runtime)
  const transport: RpcDispatchStreamingOptions = {
    ...(context.caller === undefined ? {} : { caller: context.caller }),
    ...(context.clientKind === undefined ? {} : { clientKind: context.clientKind }),
    ...(context.clientCapabilities === undefined
      ? {}
      : { clientCapabilities: context.clientCapabilities }),
    ...(context.pairedDeviceId === undefined ? {} : { pairedDeviceId: context.pairedDeviceId })
  }
  return (hostId, method, params) =>
    isLocalAvatarHost(hostId)
      ? localCaller(dispatcher, method, params, transport)
      : callRemote(routing, hostId, method, params)
}
