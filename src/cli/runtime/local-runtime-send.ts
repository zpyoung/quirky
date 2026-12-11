import type { CallerHint } from '../../shared/public-rpc/caller-hint'
import type { RuntimeMetadata } from '../../shared/runtime-bootstrap'
import type { RuntimeOrchestrationEnvelope } from '../../shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { isRequestUnsent } from './client-error-recovery'
import { readMetadata } from './metadata'
import { isUnsentConnectFailure } from './runtime-restart-wait'
import type { RuntimeSourceFence } from './runtime-source-fence'
import { sendRequest } from './transport'
import { RuntimeClientError, type RuntimeRpcResponse } from './types'
import {
  assertWorkspaceSetupCapability,
  requiredWorkspaceSetupCapability
} from './workspace-setup-capability'

export type LocalRuntimeSendAttempt<TResult> =
  | { kind: 'sent'; metadata: RuntimeMetadata; response: RuntimeRpcResponse<TResult> }
  | { kind: 'unsent'; surfaced: () => unknown }

export type LocalRuntimeSendRequest = {
  method: string
  params: unknown
  timeoutMs: number
  envelope: RuntimeOrchestrationEnvelope
  publicContract?: true
  confirm?: boolean
  caller?: CallerHint
  recover: (error: unknown, targetRuntimeId: string | null) => unknown
}

/** One local send. `unsent` means the request never reached the runtime, so the caller may retry. */
export async function attemptLocalRuntimeSend<TResult>(
  userDataPath: string,
  runtimeSourceFence: RuntimeSourceFence,
  request: LocalRuntimeSendRequest
): Promise<LocalRuntimeSendAttempt<TResult>> {
  const { method, recover } = request
  let metadata: RuntimeMetadata
  let expectedRuntimeSource: Awaited<ReturnType<RuntimeSourceFence['check']>>
  try {
    metadata = readMetadata(userDataPath)
    // Why outside recover(): a refusal here happens before anything is sent, so there is nothing to retry.
    expectedRuntimeSource = await runtimeSourceFence.check(metadata, method)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'runtime_unavailable') {
      return { kind: 'unsent', surfaced: () => error }
    }
    throw error
  }
  try {
    const setupCapability = requiredWorkspaceSetupCapability(method, request.params)
    if (setupCapability) {
      // The same per-runtime auth token fences both sends. A restart reprobes.
      const status = await sendRequest<RuntimeStatus>(
        metadata,
        'status.get',
        undefined,
        request.timeoutMs
      )
      assertWorkspaceSetupCapability(status, setupCapability, method)
    }
    const response = await sendRequest<TResult>(
      metadata,
      method,
      request.params,
      request.timeoutMs,
      request.envelope,
      expectedRuntimeSource,
      {
        publicContract: request.publicContract ? 1 : undefined,
        confirm: request.confirm,
        caller: request.caller
      }
    )
    return { kind: 'sent', metadata, response }
  } catch (error) {
    if (isUnsentConnectFailure(error)) {
      return { kind: 'unsent', surfaced: () => recover(error, metadata.runtimeId ?? null) }
    }
    throw isRequestUnsent(error) ? error : recover(error, metadata.runtimeId ?? null)
  }
}
