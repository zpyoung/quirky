import { useMemo, useState } from 'react'
import { agentSessionTranscriptRows } from '../../../src/shared/agent-session-context-clear'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../src/shared/agent-session-write-notice-copy'
import { encodeNativeChatTranscriptIdentity } from '../../../src/shared/native-chat-transcript-retention'
import {
  isNativeChatSavedAccountEngine,
  latestNativeChatSavedAccountUsageLimitCut,
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
} from '../../../src/shared/native-chat-usage-limit-cut'
import type { StructuredAgentSessionState } from '../../../src/shared/structured-agent-session-reducer'
import { structuredAgentSessionSendBody } from '../../../src/shared/structured-agent-session-send-mutation'
import type { RpcClient } from '../transport/rpc-client'
import { sendMobileStructuredAgentSessionMessage } from './mobile-structured-agent-session-send'
import { structuredSessionOperationId } from './structured-session-operation-id'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import type { MobileStructuredSends } from './use-mobile-structured-sends'

export type MobileUsageLimitContinuation = {
  busy: boolean
  continue: () => Promise<void>
}

type Attempt = { clientMessageId: string; phase: 'sending' | 'unknown' | 'closed' }
const attemptsByClient = new WeakMap<RpcClient, Map<string, Attempt>>()
const continuationBody = structuredAgentSessionSendBody(
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
  []
)

export function useMobileUsageLimitContinuation({
  client,
  sessionId,
  sessionKey,
  agent,
  enabled,
  busy,
  state,
  stateRef,
  commandPending,
  accept,
  refresh,
  onSendError,
  onActionResolved
}: {
  client: RpcClient | null
  sessionId: string | null
  sessionKey: string
  agent: string | null
  enabled: boolean
  busy: boolean
  state: StructuredAgentSessionState
  stateRef: { readonly current: StructuredAgentSessionState }
  commandPending: { current: boolean }
  accept: MobileStructuredSends['accept']
  refresh: () => void
  onSendError: MobileNativeChatSendErrorReporter
  onActionResolved?: () => void
}): MobileUsageLimitContinuation | null {
  const [, setAttempt] = useState<Attempt | null>(null)
  const cut = useMemo(
    () =>
      enabled && isNativeChatSavedAccountEngine(agent)
        ? latestNativeChatSavedAccountUsageLimitCut(
            agentSessionTranscriptRows(state.items),
            state.submissions
          )
        : null,
    [agent, enabled, state.items, state.submissions]
  )
  const fence = state.fence
  if (!cut || !client || !sessionId || state.status !== 'ready' || !state.epoch || fence === null) {
    return null
  }
  const key = encodeNativeChatTranscriptIdentity([sessionKey, state.epoch, cut.turnItemId])
  const prior = attemptsByClient.get(client)?.get(key)
  if (
    prior?.phase === 'closed' ||
    (prior && state.submissions.some((row) => row.clientMessageId === prior.clientMessageId))
  ) {
    return null
  }
  return {
    busy: busy || prior?.phase === 'sending',
    continue: async () => {
      const current = stateRef.current
      if (busy || commandPending.current || current !== state) {
        return
      }
      let attempts = attemptsByClient.get(client)
      if (!attempts) {
        attempts = new Map()
        attemptsByClient.set(client, attempts)
      }
      const previous = attempts.get(key)
      if (previous && previous.phase !== 'unknown') {
        return
      }
      const clientMessageId = previous?.clientMessageId ?? structuredSessionOperationId()
      const attempt = { clientMessageId, phase: 'sending' } as const
      attempts.set(key, attempt)
      setAttempt(attempt)
      let superseded = false
      const queuedAt = Date.now()
      const outcome = await sendMobileStructuredAgentSessionMessage({
        client,
        sessionId,
        expectedRuntimeFence: fence,
        text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
        attachments: [],
        usageLimitContinuationOfTurnItemId: cut.turnItemId,
        clientMessageId,
        onAccepted: (cursor) =>
          accept({
            body: continuationBody,
            clientMessageId,
            queuedAt,
            ...(cursor ? { recordedCursor: cursor } : {})
          }),
        onRefusal: (refusal) => {
          superseded =
            refusal.code === 'agent_session_operation_invalid' &&
            refusal.details?.reason === 'continuationSuperseded'
        },
        onError: onSendError
      })
      attempts.delete(key)
      const phase =
        superseded || outcome === 'accepted' || outcome === 'queued'
          ? 'closed'
          : outcome === 'unknown'
            ? 'unknown'
            : null
      const settled: Attempt | null = phase ? { clientMessageId, phase } : null
      if (settled) {
        attempts.set(key, settled)
        if (attempts.size > 32) {
          for (const [oldest, entry] of attempts) {
            if (entry.phase !== 'sending') {
              attempts.delete(oldest)
              break
            }
          }
        }
      }
      setAttempt(settled)
      if (superseded) {
        // Refresh only the reader that owned the refused action.
        if (stateRef.current.epoch === state.epoch) {
          refresh()
        }
      } else if (outcome === 'unknown') {
        onSendError(AGENT_SESSION_WRITE_NOTICE_COPY.sendOutcomeLost)
      } else if (outcome === 'accepted') {
        onActionResolved?.()
      }
    }
  }
}
