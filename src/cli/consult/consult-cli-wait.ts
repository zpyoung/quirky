import { RuntimeRpcFailureError, type RuntimeClient } from '../runtime-client'
import { ConsultEnvelope, consultWaitInstruction } from '../../shared/rpc-contract/consult-params'
import {
  ASK_DEFAULT_CHUNK_MS,
  resolveAskWaitClientTimeoutMs
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  callWithTransportRetry,
  isRetryableTransportError
} from '../fork-ask-question-tool/ask-cli-transport-retry'
import {
  ASK_CLI_BUSY_BACKOFF_MS,
  ASK_CLI_BUSY_JITTER_MS,
  ASK_CLI_TRANSPORT_LOSS_PAUSE_MS
} from '../fork-ask-question-tool/ask-cli-wait'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pauseBeforeRetry(error: unknown): number | null {
  if (error instanceof RuntimeRpcFailureError && error.code === 'runtime_busy') {
    return ASK_CLI_BUSY_BACKOFF_MS + Math.random() * ASK_CLI_BUSY_JITTER_MS
  }
  return isRetryableTransportError(error) ? ASK_CLI_TRANSPORT_LOSS_PAUSE_MS : null
}

function pending(consultId: string): ConsultEnvelope {
  return { status: 'pending', consultId, instruction: consultWaitInstruction(consultId) }
}

/**
 * Blocks on `agentSession.consult.wait` for one chunk and resolves to its envelope, or to a
 * resumable `pending` one once the chunk is spent. A busy host or a dropped transport is retried
 * inside the chunk, because the consult runs on the host either way; a runtime that never answered
 * still surfaces "Quirky is not running".
 */
export async function waitConsultChunkWithRetry(
  client: RuntimeClient,
  consultId: string,
  chunkMs: number | undefined,
  hasContactedRuntime: boolean
): Promise<ConsultEnvelope> {
  let contacted = hasContactedRuntime
  const deadline = Date.now() + (chunkMs ?? ASK_DEFAULT_CHUNK_MS)
  let attemptChunkMs = chunkMs ?? ASK_DEFAULT_CHUNK_MS
  for (;;) {
    try {
      const response = await callWithTransportRetry(() =>
        client.call<unknown>(
          'agentSession.consult.wait',
          { consultId, chunkMs: attemptChunkMs },
          { timeoutMs: resolveAskWaitClientTimeoutMs(attemptChunkMs) }
        )
      )
      return ConsultEnvelope.parse(response.result)
    } catch (error) {
      if (error instanceof RuntimeRpcFailureError) {
        contacted = true
      }
      if (!contacted && isRetryableTransportError(error)) {
        throw error
      }
      const pause = pauseBeforeRetry(error)
      if (pause === null) {
        throw error
      }
      if (Date.now() + pause >= deadline) {
        return pending(consultId)
      }
      await delay(pause)
      attemptChunkMs = Math.max(deadline - Date.now(), 1)
    }
  }
}
