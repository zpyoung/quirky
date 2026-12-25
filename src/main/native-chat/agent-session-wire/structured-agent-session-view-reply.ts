// A person's answer to a decision an agent showed with `quirky view`. It is a send whose words the
// host writes: admitted, queued, delivered and recovered as one, under the operation id as its
// message id. The journal's acceptor commits the answer, that message and the receipt together, so
// one answer wins however many devices submit, and a retry reads back what was recorded.
//
// It answers the view and nothing else. A pending approval or question holds it as a queued card,
// as it holds any send, and is never resolved by it.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../shared/agent-session-journal-types'
import type { AgentJournalVisualItem } from '../../../shared/agent-session-journal-v1-items'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionWireRefusal
} from '../../../shared/agent-session-wire'
import { queueBatchBodyEligible } from '../../../shared/agent-session-queue-batch'
import { structuredChatPromptFits } from '../../../shared/rpc-contract/structured-agent-session-message-params'
import { agentSessionSendBodyFingerprint } from '../../../shared/structured-agent-session-send-mutation'
import { checkStoredViewSpec } from '../../../shared/view-spec/stored-view-spec'
import { viewInteractionState } from '../../../shared/view-spec/view-interaction-record'
import type {
  AcceptedViewReply,
  StoredViewInteraction,
  ViewReply,
  ViewReplyDelivery,
  ViewReplyResult
} from '../../../shared/view-spec/view-interaction-types'
import { viewReplyDelivery } from '../../../shared/view-spec/view-reply-delivery'
import { viewReplyMessage } from '../../../shared/view-spec/view-reply-message'
import { checkViewReply, viewReplyRefusal } from '../../../shared/view-spec/view-reply-validation'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { JournalViewReplyAcceptanceInput } from '../agent-session-journal/journal-view-reply-acceptance'
import { contextStructuredAgentSessionCurrentWork } from './structured-agent-session-current-work'
import { captureStructuredExecutionOptions } from './structured-agent-session-execution-options'
import type { StructuredAgentSessionCaller } from './structured-agent-session-host-types'
import {
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import { shouldQueueStructuredAgentSessionSend } from './structured-agent-session-queued-messages'
import { structuredAgentSessionHostInstance } from './structured-agent-session-queued-pause'
import { queuedMessagesPublishedBytesRefusal } from './structured-agent-session-queued-published-bytes'
import { runAfterRewindStart } from './structured-agent-session-ready-operation'
import {
  sendPreparation,
  structuredAgentSessionSendBlock
} from './structured-agent-session-send-preparation'
import {
  messageWriteRefusal,
  type AgentSessionTurnContext,
  type TurnOutcome
} from './structured-agent-session-turns'
import { isViewSuperseded } from './structured-agent-session-view-superseded'
import { isVisual, storedContent, visualIdentity } from './structured-agent-session-visuals'

export type StructuredAgentSessionViewReply = ViewReply & {
  envelope: AgentSessionMutationEnvelope
  /** Host-local: called with the message once the answer is checked, before anything is written. */
  accepting?: (message: AgentJournalMessageItem) => void
}

type ViewReplyRefusal = Extract<ViewReplyResult, { ok: false }>
type AcceptedReply = { reply: AcceptedViewReply; delivery?: ViewReplyDelivery }

/** Leaves the mutation before anything is written, so admission records nothing. */
class ViewReplyRefusedError extends Error {
  constructor(readonly refusal: ViewReplyRefusal) {
    super(refusal.reason)
    this.name = 'ViewReplyRefusedError'
  }
}

export async function replyToStructuredAgentSessionView(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: StructuredAgentSessionViewReply,
  arrival: { clearInFlight: boolean; debateRunning: () => boolean }
): Promise<ViewReplyResult> {
  const result = await submitReply(context, caller, params, arrival)
  if (!result.ok) {
    // never the view, the chat or a value: which refusal, and how much was submitted
    context.deps.logger.warn('an answer to a view was not accepted', {
      scope: 'view-reply',
      reason: result.reason,
      answers: Object.keys(params.values).length
    })
  }
  return result
}

async function submitReply(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: StructuredAgentSessionViewReply,
  arrival: { clearInFlight: boolean; debateRunning: () => boolean }
): Promise<ViewReplyResult> {
  const { envelope } = params
  if (context.deps.store.readOnly) {
    return {
      ok: false,
      reason: 'session-refused',
      message: 'This host cannot write to the chat right now.'
    }
  }
  const plan = viewReplyPlan(context, params, arrival.debateRunning)
  try {
    const result = await runAfterRewindStart(
      context,
      caller.callerKey,
      envelope,
      plan,
      (selection) =>
        runStructuredAgentSessionMutation(
          context,
          caller,
          envelope,
          plan,
          sendPreparation(context, envelope, arrival, selection)
        )
    )
    return result.ok
      ? { ok: true, ...result.value, replayed: result.replayed }
      : operationRefusal(result.refusal)
  } catch (error) {
    if (error instanceof ViewReplyRefusedError) {
      return error.refusal
    }
    throw error
  }
}

function viewReplyPlan(
  context: StructuredAgentSessionMutationContext,
  params: StructuredAgentSessionViewReply,
  debateRunning: () => boolean
): MutationPlan<AcceptedReply> {
  const { viewId, expectedVersion, actionId, values, envelope } = params
  let accepting: AcceptedViewReply | undefined
  return {
    method: 'agentSession.view.reply',
    fields: { viewId, expectedVersion, actionId, values },
    // The operation id is the message id, one key across every device.
    operationIdScope: 'global',
    conversationWrite: true,
    commandReceipt: {
      result: () => {
        if (!accepting) {
          throw new Error('an accepted view answer requires its reply')
        }
        return { kind: 'view-reply', viewId, reply: accepting }
      }
    },
    run: async (ctx) => {
      const record = context.deps.store.getRecord(ctx.sessionId)
      const blocked = structuredAgentSessionSendBlock(record)
      if (blocked) {
        return blocked
      }
      const takesAnswers = context.deps.takesViewAnswers?.() !== false
      const { reply, message } = checkedReply(ctx.journal, record, params, takesAnswers)
      const placed = placeReply(context, ctx, record, message, debateRunning())
      if (!placed.ok) {
        return placed
      }
      params.accepting?.(message)
      accepting = reply
      return acceptReply(ctx, params, {
        reply,
        message: {
          clientMessageId: envelope.clientOperationId,
          payloadFingerprint: agentSessionSendBodyFingerprint(ctx.sessionId, message),
          body: message,
          options: placed.value.options
        },
        delivery: placed.value.delivery
      })
    },
    replay: ({ journal }, _outcome, receipt) =>
      receipt?.kind === 'view-reply' ? withDelivery(journal, receipt.reply) : null
  }
}

/** The answer in the stored view's own wording and the message that carries it, or a refusal. */
function checkedReply(
  journal: AgentSessionJournal,
  record: AgentSessionRecord | null,
  params: StructuredAgentSessionViewReply,
  takesAnswers: boolean
): { reply: AcceptedViewReply; message: AgentJournalMessageItem } {
  const { viewId, actionId, values, envelope } = params
  const { view, interaction } = openView(journal, params)
  // after the view's own state, so an answered or closed one still says so
  if (!takesAnswers) {
    throw new ViewReplyRefusedError({ ok: false, reason: 'unsupported' })
  }
  if (isViewSuperseded(journal, record, viewId)) {
    throw new ViewReplyRefusedError({ ok: false, reason: 'superseded' })
  }
  const stored = checkStoredViewSpec(storedContent(view), interaction)
  if (!stored.ok) {
    throw new ViewReplyRefusedError({ ok: false, reason: 'spec-unavailable' })
  }
  const checked = checkViewReply(stored.spec, { actionId, values })
  if (!checked.ok) {
    throw new ViewReplyRefusedError(checked)
  }
  const message = viewReplyMessage(
    { viewId, title: view.title ?? stored.spec.title },
    checked.reply
  )
  if (!structuredChatPromptFits(message.blocks)) {
    throw new ViewReplyRefusedError({
      ok: false,
      reason: 'invalid-values',
      errors: [{ path: 'values', message: 'are too long to send as one message' }]
    })
  }
  return {
    reply: {
      ...checked.reply,
      viewVersion: view.version,
      messageId: envelope.clientOperationId
    },
    message
  }
}

/** The view as it stands, when it still takes an answer to the version the person saw. */
function openView(
  journal: AgentSessionJournal,
  { viewId, expectedVersion }: Pick<ViewReply, 'viewId' | 'expectedVersion'>
): { view: AgentJournalVisualItem; interaction: StoredViewInteraction } {
  const view = journal.itemBody(agentJournalItemKey(visualIdentity(viewId)))
  if (!isVisual(view)) {
    throw new ViewReplyRefusedError({ ok: false, reason: 'not-found' })
  }
  const state = viewInteractionState(view)
  const reason = viewReplyRefusal(state, expectedVersion)
  const { interaction } = view
  if (reason || !interaction) {
    throw new ViewReplyRefusedError({
      ok: false,
      reason: reason ?? 'not-interactive',
      ...(state?.status === 'answered' ? withDelivery(journal, state.reply) : {})
    })
  }
  return { view, interaction }
}

/** Where the message goes, decided as for a person's send that may wait in the queue. */
function placeReply(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  record: AgentSessionRecord | null,
  message: AgentJournalMessageItem,
  interjecting: boolean
): TurnOutcome<
  Pick<JournalViewReplyAcceptanceInput, 'delivery'> &
    Pick<JournalViewReplyAcceptanceInput['message'], 'options'>
> {
  const queued =
    !interjecting &&
    shouldQueueStructuredAgentSessionSend({
      journal: ctx.journal,
      record,
      work: contextStructuredAgentSessionCurrentWork(ctx)
    })
  const full = queued ? queuedMessagesPublishedBytesRefusal(ctx.journal, message, true) : null
  if (full) {
    return { ok: false, refusal: full }
  }
  const captured = captureStructuredExecutionOptions(ctx, undefined)
  if ('refusal' in captured) {
    return { ok: false, refusal: captured.refusal }
  }
  const { options } = captured
  if (!queued) {
    return { ok: true, value: { options, delivery: { kind: interjecting ? 'in-place' : 'send' } } }
  }
  const agent =
    context.deps.queuedHarnessSwitch && queueBatchBodyEligible(message) ? ctx.agent : undefined
  return {
    ok: true,
    value: {
      options,
      delivery: {
        kind: 'queue',
        hostInstance: structuredAgentSessionHostInstance(),
        optionsAgent: ctx.agent,
        ...(agent ? { agent } : {})
      }
    }
  }
}

async function acceptReply(
  ctx: AgentSessionTurnContext,
  params: StructuredAgentSessionViewReply,
  accepted: Pick<JournalViewReplyAcceptanceInput, 'message' | 'delivery'> & {
    reply: AcceptedViewReply
  }
): Promise<TurnOutcome<AcceptedReply>> {
  const { journal, operationReceipt } = ctx
  const { reply, message, delivery } = accepted
  if (!operationReceipt) {
    throw new Error('an answer to a view is accepted with its receipt')
  }
  const identity = visualIdentity(params.viewId)
  try {
    await journal.viewReplies.accept(
      {
        // A producer's update or close is outside the chat's queue, so the view is read again here.
        answer: () => {
          const { view, interaction } = openView(journal, params)
          const body = {
            ...view,
            version: view.version + 1,
            interaction: { ...interaction, reply }
          }
          return { identity, body }
        },
        row: {
          fence: ctx.fence,
          turnScope:
            journal.item(agentJournalItemKey(identity))?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
        },
        message,
        delivery
      },
      operationReceipt
    )
  } catch (error) {
    if (error instanceof ViewReplyRefusedError) {
      throw error
    }
    return messageWriteRefusal(ctx, error)
  }
  return { ok: true, value: withDelivery(journal, reply) }
}

function withDelivery(journal: AgentSessionJournal, reply: AcceptedViewReply): AcceptedReply {
  const delivery = viewReplyDelivery(reply.messageId, {
    submissions: journal.submissions(),
    cards: journal.queuedMessages.list()
  })
  return { reply, ...(delivery ? { delivery } : {}) }
}

function operationRefusal(refusal: AgentSessionWireRefusal): ViewReplyRefusal {
  switch (refusal.code) {
    case 'agent_session_operation_conflict':
      return { ok: false, reason: 'operation-conflict' }
    case 'agent_session_operation_unknown':
      return { ok: false, reason: 'operation-unknown' }
    default:
      return {
        ok: false,
        reason: 'session-refused',
        ...(refusal.message ? { message: refusal.message } : {})
      }
  }
}
