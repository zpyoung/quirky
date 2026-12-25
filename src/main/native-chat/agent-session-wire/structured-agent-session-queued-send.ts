// A send's queue step around its immediate path: the queue decision before it. Its
// accepted turn lifts a paused queue (`queued-message-pause.ts`), not anything here.

import type { AgentSessionSendResult } from '../../../shared/agent-session-wire'
import type { StructuredAgentSessionSendControl } from '../../../shared/structured-agent-session-send-mutation'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-host-mutations'
import { limitedAgentSessionRefusal } from './structured-agent-session-limits'
import { readOnlyModeRefusal } from './structured-agent-session-option-intent'
import { maybeQueueStructuredAgentSessionSend } from './structured-agent-session-queued-messages'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

export async function runQueueableStructuredAgentSessionSend(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  params: {
    envelope: { clientOperationId: string }
    body: AgentJournalMessageItem
    delivery?: 'queue-if-active'
    queuedAgent?: StructuredAgentSessionSendControl['queuedAgent']
    queuedImageCards?: boolean
    options?: Readonly<Record<string, string>>
    userSend?: true
    personsMessage?: true
    beforeRun?: () => void
  },
  immediate: () => Promise<TurnOutcome<AgentSessionSendResult>>
): Promise<TurnOutcome<AgentSessionSendResult>> {
  const record = context.deps.store.getRecord(ctx.sessionId)
  const model = params.options?.model
  if (
    (params.queuedAgent !== undefined && params.queuedAgent !== record?.provider) ||
    (model !== undefined && model !== record?.options?.model)
  ) {
    const refusal = limitedAgentSessionRefusal(record)
    if (refusal) {
      return { ok: false, refusal }
    }
  }
  const fixedMode = params.options?.interactionMode === 'plan' ? readOnlyModeRefusal(record) : null
  if (fixedMode) {
    return { ok: false, refusal: fixedMode }
  }
  // The queue decision runs first: a capable send while the session owes work (a
  // /compact included — it is a queued message like any other) becomes a draft;
  // only a `blocked` hold, which never queues, falls through to the refusal.
  const queued = await maybeQueueStructuredAgentSessionSend(context, ctx, params)
  if (queued) {
    return queued
  }
  return immediate()
}
