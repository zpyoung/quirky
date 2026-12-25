import { useMemo } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../../shared/agent-session-queued-message-wire'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session-view-reply-capabilities'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { viewReplyDelivery } from '../../../../../../shared/view-spec/view-reply-delivery'
import type { ViewReplySurface } from '../../../../../../shared/view-spec/view-answer-phase'
import { viewAnswererFor } from './view-reply-submission'

const NO_CARDS: readonly AgentSessionQueuedMessage[] = []

/** How the views of one chat are answered, for its built-in and plugin timelines alike. */
export function useViewReplySurface(args: {
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null
  submissions: readonly AgentJournalSubmission[]
  queuedCards: readonly AgentSessionQueuedMessage[] | null
}): ViewReplySurface {
  const { target, sessionId, fence, submissions } = args
  const cards = args.queuedCards ?? NO_CARDS
  const publishes = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY
  )
  const replies = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
  )
  // taking replies without publishing decisions leaves nothing on that host to answer
  const support = publishes === 'supported' ? replies : publishes
  const answer = useMemo(
    () => (fence === null ? null : viewAnswererFor(target, sessionId, fence)),
    [fence, sessionId, target]
  )
  return useMemo(
    () => ({
      support,
      answer,
      delivery: (messageId) => viewReplyDelivery(messageId, { submissions, cards })
    }),
    [answer, cards, submissions, support]
  )
}
