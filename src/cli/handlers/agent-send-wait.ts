import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendResult,
  type AgentWaitResult
} from '../../shared/agent-send-wait-contract'
import { isOrchestrationRetryRequestId } from '../../shared/orchestration-retry-request-id'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../../shared/quirky-session-address'
import type { CommandHandler } from '../dispatch'
import { getOptionalPositiveIntegerFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { readRetryRequestFlag } from '../retry-request-flag'
import { RuntimeClientError } from '../runtime-client'

export const AGENT_SEND_WAIT_HANDLERS: Record<string, CommandHandler> = {
  'agent send': async ({ flags, client, json }) => {
    const retryRequest = readRetryRequestFlag(flags)
    const now = flags.get('now') === true
    const response = await client
      .call<AgentSendResult>(
        'agent.send',
        {
          id: getRequiredStringFlag(flags, 'id'),
          text: getRequiredStringFlag(flags, 'text'),
          ...(now ? { now: true } : {}),
          ...(retryRequest ? { replayOnly: true } : {})
        },
        retryRequest ? { orchestrationRequestId: retryRequest } : undefined
      )
      .catch((error: unknown) => {
        throw explainError(error, 'send', client.environmentSelector, flags.has('pairing-code'))
      })
    if (response.result.status === 'refused') {
      throw new RuntimeClientError(
        response.result.code,
        `${response.result.message} Nothing was sent.`
      )
    }
    const environment = client.environmentSelector
    const host = environment ? ` --environment ${JSON.stringify(environment)}` : ''
    const pairing =
      !environment && flags.has('pairing-code') ? ' (pass the same --pairing-code)' : ''
    printResult(response, json, (result) => {
      if (result.status !== 'accepted') {
        return result.message
      }
      const { receipt } = result
      const delivery =
        receipt.delivery === 'admitted_queued'
          ? 'queued behind the current turn'
          : receipt.kind === 'terminal'
            ? 'terminal input accepted'
            : 'submitted to the chat'
      return `Accepted by ${QUIRKY_SESSION_ADDRESS_PREFIX}${receipt.quirkySessionId} (${delivery}). This does not prove the agent answered.\nrequest ID: ${receipt.requestId}\nWait: quirky agent wait ${receipt.requestId}${host}${pairing}`
    })
  },
  'agent wait': async ({ flags, client, json }) => {
    const requestId = getRequiredStringFlag(flags, 'request-id')
    if (!isOrchestrationRetryRequestId(requestId)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the request ID from quirky agent send, not an agent session ID.'
      )
    }
    const seconds = getOptionalPositiveIntegerFlag(flags, 'timeout')
    if (seconds !== undefined && seconds * 1000 > AGENT_WAIT_MAX_MS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout can be at most ${AGENT_WAIT_MAX_MS / 1000} seconds.`
      )
    }
    const timeoutMs = seconds === undefined ? AGENT_WAIT_DEFAULT_MS : seconds * 1000
    const response = await client
      .call<AgentWaitResult>(
        'agent.wait',
        { requestId, timeoutMs },
        { timeoutMs: timeoutMs + 10_000 }
      )
      .catch((error: unknown) => {
        throw explainError(error, 'wait', client.environmentSelector, flags.has('pairing-code'))
      })
    printResult(response, json, formatWait)
    process.exitCode =
      response.result.status === 'done' ? 0 : response.result.status === 'timed_out' ? 2 : 1
  }
}

function explainError(
  error: unknown,
  verb: 'send' | 'wait',
  environment: string | null,
  paired: boolean
): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (
    error.code === 'method_not_found' ||
    error.code === 'method_not_supported' ||
    error.code === 'orchestration_migration_required'
  ) {
    const host = environment ?? (paired ? 'the paired host' : 'this computer')
    return new RuntimeClientError(
      'incompatible_runtime',
      `Update Quirky on ${host} to use quirky agent ${verb}.${verb === 'send' ? ' This attempt sent nothing.' : ''}`
    )
  }
  const data = error.data
  if (
    verb === 'send' &&
    (error.code === 'runtime_timeout' ||
      error.code === 'runtime_unavailable' ||
      error.code === 'operation_unknown') &&
    typeof data === 'object' &&
    data !== null &&
    'orchestrationRequestId' in data &&
    typeof data.orchestrationRequestId === 'string'
  ) {
    return new RuntimeClientError(
      error.code,
      `${error.message} The send may have landed. Repeat the exact command with --retry-request ${data.orchestrationRequestId} on the same host to recover this request without starting a new send.`,
      data
    )
  }
  return error
}

function formatWait(result: AgentWaitResult): string {
  switch (result.status) {
    case 'done':
      return result.outcome === 'idle'
        ? 'done: Quirky observed a turn start for this prompt and the terminal returned to idle. Read the output to check the answer.'
        : `done: the chat turn ended (${result.outcome}${result.turn === 'shared' ? ', shared with another message' : ''}).`
    case 'timed_out':
      return `timed_out: ${result.stage === 'queued' ? 'the send is still queued' : result.stage === 'submitted' ? 'no turn start was observed' : 'the turn has not settled'}${result.blockedOn ? `; waiting for ${result.blockedOn}` : ''}. Run the same wait again to keep waiting.`
    case 'unproven':
      return result.reason === 'receipt_unavailable'
        ? 'unproven (receipt_unavailable): use the request ID printed by quirky agent send and run the wait as the same caller on the same host.'
        : `unproven (${result.reason}): Quirky could not prove this send’s turn ended.`
    case 'fenced':
      return `fenced (${result.reason}): the original conversation or process was replaced.`
    case 'refused':
      return `refused (${result.reason}): ${result.message ?? 'No turn took the message.'}`
  }
}
