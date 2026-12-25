import { useMemo } from 'react'
import type { AgentSessionQueuedMessage } from '../../../../src/shared/agent-session-queued-message-wire'
import type { StructuredAgentSessionState } from '../../../../src/shared/structured-agent-session-reducer'
import { viewReplyDelivery } from '../../../../src/shared/view-spec/view-reply-delivery'
import type { MobileStructuredAgentSessionArgs } from '../mobile-structured-agent-session-contract'
import { mobileTurnUndoCaller } from '../turn-undo/mobile-turn-undo-caller'
import { mobileDecisionAnswerer } from './mobile-decision-answerer'
import type { MobileDecisionHost } from './mobile-decision-host-context'

const NO_CARDS: readonly AgentSessionQueuedMessage[] = []

/** How one chat's decisions are answered from this phone. */
export function useMobileDecisionHost(
  chat: MobileStructuredAgentSessionArgs,
  state: Pick<StructuredAgentSessionState, 'fence' | 'submissions'>,
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  isWorking: boolean
): MobileDecisionHost | null {
  const { client, sessionId, hostSupport, sourceIdentity: hostKey = '' } = chat
  const { fence, submissions } = state
  const cards = queuedMessages ?? NO_CARDS
  // not while the chat is off screen, its host is away or the pairing was revoked
  const live = chat.enabled && chat.connected
  const support =
    hostSupport === null ? 'unknown' : hostSupport.viewReplies ? 'supported' : 'unsupported'
  const answer = useMemo(
    () =>
      live && client && sessionId && fence !== null
        ? mobileDecisionAnswerer(client, sessionId, fence)
        : null,
    [client, fence, live, sessionId]
  )
  const turnUndo = useMemo(
    () =>
      live && client && sessionId && fence !== null
        ? mobileTurnUndoCaller(client, sessionId, fence)
        : null,
    [client, fence, live, sessionId]
  )
  return useMemo(
    () =>
      sessionId === null
        ? null
        : {
            hostKey,
            sessionId,
            surface: {
              support,
              answer,
              delivery: (messageId) => viewReplyDelivery(messageId, { submissions, cards })
            },
            turnUndo,
            isWorking
          },
    [answer, cards, hostKey, isWorking, sessionId, submissions, support, turnUndo]
  )
}
