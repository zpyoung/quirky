import { join } from 'node:path'
import { z } from 'zod'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import {
  sessionCancelTurnResult,
  type SessionCancelTurnParams,
  type SessionCancelTurnResult
} from '../../shared/plugins/session-operations'
import { operationFile, operationKey } from './plugin-operation-file'
import { launchedTerminal, readFreshTerminals, readTerminals } from './plugin-session-inventory'
import {
  isLaunchedChatLive,
  requestIdOf,
  type FoundLaunch,
  type SessionAddress
} from './plugin-session-launches'
import type { PluginSessionRuntime } from './plugin-session-runtime'

/** The launch behind a session id, as the sessions owner records it. */
export type LaunchedSessionLookup = (
  pluginKey: string,
  projectKey: string,
  sessionId: string
) => Promise<{ row: FoundLaunch; session: SessionAddress } | null>

/**
 * `sessions.cancelTurn`: cancel the in-flight turn of a plugin-launched session without
 * stopping it. Settled outcomes are recorded by operation id, so a repeat answers the
 * recording instead of cancelling whatever turn runs later.
 */
export function createSessionTurnCanceller(
  profileDirectory: string,
  host: PluginSessionRuntime,
  findLaunched: LaunchedSessionLookup
) {
  const turnCancels = operationFile(
    join(profileDirectory, 'plugin-session-cancels.json'),
    sessionCancelTurnResult
  )
  const cancelling = new Map<string, Promise<SessionCancelTurnResult>>()

  const cancelOnce = async (
    key: string,
    pluginKey: string,
    params: SessionCancelTurnParams
  ): Promise<SessionCancelTurnResult> => {
    const recorded = await turnCancels.get(key)
    if (recorded) {
      return recorded
    }
    const settle = async (result: SessionCancelTurnResult): Promise<SessionCancelTurnResult> => {
      await turnCancels.set(key, result)
      return result
    }
    const refused = (
      code: Extract<SessionCancelTurnResult, { status: 'refused' }>['code'],
      reason: string
    ): Promise<SessionCancelTurnResult> =>
      settle({ status: 'refused', code, reason: reason.slice(0, 1000) })
    const found = await findLaunched(pluginKey, params.projectKey, params.sessionId)
    if (!found) {
      return refused('not_found', 'No session launched by this plugin in this project.')
    }
    const { session } = found
    if (session.surface === 'terminal') {
      if (params.turnId) {
        return refused('turn_mismatch', 'Terminal sessions have no turn to fence.')
      }
      const match =
        launchedTerminal(host, session, await readTerminals(host)) ??
        launchedTerminal(host, session, await readFreshTerminals(host))
      if (
        !match ||
        match.exitCause ||
        match.verdict === 'exited' ||
        (match.quirkySessionId && match.quirkySessionId !== session.sessionId)
      ) {
        return refused('not_active', 'The terminal agent is not running.')
      }
      // Saved first, because a repeat after a crash must not interrupt a later turn.
      await refused('cancel_failed', 'Quirky closed before it could confirm the interrupt.')
      const response = await host.call('terminal.send', {
        terminal: match.handle,
        interrupt: true
      })
      if (!response.ok) {
        return refused('cancel_failed', response.message)
      }
      const accepted = z
        .object({ send: z.object({ accepted: z.boolean() }) })
        .safeParse(response.result).data?.send.accepted
      if (accepted !== true) {
        return refused('cancel_failed', 'The terminal did not accept the interrupt.')
      }
      return settle({ status: 'cancelled', turnId: null })
    }
    const chat = (await host.chats()).find((c) => c.sessionId === session.sessionId)
    if (!chat || !isLaunchedChatLive(found.row, chat)) {
      return refused('not_active', 'The chat is not running a turn.')
    }
    const fields = params.turnId ? { turnId: params.turnId } : {}
    const response = await host.call('agentSession.cancel', {
      envelope: {
        sessionId: session.sessionId,
        clientOperationId: requestIdOf(key),
        expectedRuntimeFence: chat.runtimeFence ?? 1,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId: session.sessionId,
          fields
        })
      },
      ...(params.turnId ? { turnId: params.turnId } : {})
    })
    if (!response.ok) {
      return refused('cancel_failed', response.message)
    }
    const result = z
      .object({ cancelled: z.boolean(), turnId: z.string().optional() })
      .safeParse(response.result)
    if (!result.success) {
      return refused('cancel_failed', 'Unreadable cancel result.')
    }
    if (!result.data.cancelled) {
      return params.turnId
        ? refused('turn_mismatch', 'That turn is not the current turn.')
        : refused('not_active', 'No turn is in flight.')
    }
    return settle({ status: 'cancelled', turnId: result.data.turnId ?? params.turnId ?? null })
  }

  return (pluginKey: string, params: SessionCancelTurnParams): Promise<SessionCancelTurnResult> => {
    const key = operationKey(pluginKey, params.projectKey, params.operationId)
    const running = cancelling.get(key)
    if (running) {
      return running
    }
    const cancel = cancelOnce(key, pluginKey, params).finally(() => cancelling.delete(key))
    cancelling.set(key, cancel)
    return cancel
  }
}
