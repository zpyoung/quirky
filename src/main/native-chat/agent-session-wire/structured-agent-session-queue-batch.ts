import {
  queueBatchBodyEligible,
  type AgentSessionQueueBatchEntry,
  type AgentSessionQueueBatchResult
} from '../../../shared/agent-session-queue-batch'
import { agentSessionOperationKey } from '../../../shared/agent-session-operation-ledger'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../shared/agent-session-wire'
import { agentSessionSendBodyFingerprint } from '../../../shared/structured-agent-session-send-mutation'
import { combinedQueueBody, queueExecutionGroups } from './structured-agent-session-queue-groups'
import { QueuedMessageNotConsumableError } from '../agent-session-journal/queued-message-consume-error'
import {
  isUnsettledQueuedMessage,
  type QueuedMessageRow
} from '../agent-session-journal/queued-message-table'
import { contextStructuredAgentSessionCurrentWork } from './structured-agent-session-current-work'
import type { StructuredAgentSessionCaller } from './structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { journalRowReceiptResult } from './structured-agent-session-mutation-plans'
import { queuedCardForLiveAgent } from './structured-agent-session-execution-options'
import { structuredQueueHold } from './structured-agent-session-queued-messages'
import { mutateQueued } from './structured-agent-session-queued-mutations'
import { structuredAgentSessionHostInstance } from './structured-agent-session-queued-pause'

function invalid(message: string) {
  return {
    ok: false as const,
    refusal: { code: 'agent_session_operation_invalid' as const, message }
  }
}

const CHANGED = 'The queue changed. Check the messages and try again.'

export function sendAllQueuedStructuredAgentMessages(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; entries: AgentSessionQueueBatchEntry[] }
): Promise<AgentSessionMutationResult<AgentSessionQueueBatchResult>> {
  const { envelope, entries } = params
  const clientMessageId = envelope.clientOperationId
  return mutateQueued(context, caller, envelope, {
    method: 'agentSession.queuedMessagesSendAll',
    fields: { entries },
    conversationWrite: true,
    commandReceipt: { result: (row) => journalRowReceiptResult(row, 'submission', 'tombstone') },
    run: async (ctx) => {
      const record = context.deps.store.getRecord(ctx.sessionId)
      const work = contextStructuredAgentSessionCurrentWork(ctx)
      if (structuredQueueHold({ record, work }) !== null) {
        return invalid('Wait for the conversation to be idle before sending the queue.')
      }
      const queue = ctx.journal.queuedMessages
      const rows: QueuedMessageRow[] = []
      for (const row of queue.list().filter(isUnsettledQueuedMessage)) {
        const card = queuedCardForLiveAgent(ctx, row)
        if ('refusal' in card) {
          return { ok: false, refusal: card.refusal }
        }
        rows.push(card.row)
      }
      if (
        rows.length < 2 ||
        rows.length !== entries.length ||
        rows.some(
          (row, index) =>
            row.messageId !== entries[index]?.messageId ||
            agentSessionSendBodyFingerprint(ctx.sessionId, row.body) !== entries[index]?.fingerprint
        )
      ) {
        return invalid(CHANGED)
      }
      if (
        queue.editLeases.heldIds(rows).size ||
        rows.some(({ body, holdReason }) => holdReason !== null || !queueBatchBodyEligible(body))
      ) {
        return invalid('Finish editing or send held messages and commands individually first.')
      }
      if (!record) {
        return invalid(CHANGED)
      }
      const groups = queueExecutionGroups(rows, record.provider)
      const head = rows[0]
      try {
        if (groups.length > 1 || (head?.agent && head.agent !== record.provider)) {
          if (groups.some((group) => !combinedQueueBody(group))) {
            return invalid('A group in the queue exceeds the limits for one message.')
          }
          await ctx.journal.armQueueGroups(
            {
              groups: groups.map((group) =>
                group.map((row) => (row.agent ? row : { ...row, agent: record.provider }))
              ),
              operationId: clientMessageId,
              fence: ctx.fence
            },
            ctx.operationReceipt
          )
          return { ok: true, value: { clientMessageId } }
        }
        const body = combinedQueueBody(rows)
        if (!body) {
          return invalid('The queued messages exceed the limits for one message.')
        }
        const options = head?.options
        await ctx.journal.appendQueueBatch(
          {
            clientMessageId,
            origin: 'client',
            payloadFingerprint: agentSessionSendBodyFingerprint(ctx.sessionId, body),
            body,
            ...(options ? { options } : {}),
            fence: ctx.fence,
            handoverRecorded: true
          },
          rows,
          agentSessionOperationKey(ctx.resolvedBy, clientMessageId),
          structuredAgentSessionHostInstance(),
          ctx.operationReceipt
        )
      } catch (error) {
        if (error instanceof QueuedMessageNotConsumableError) {
          return invalid(CHANGED)
        }
        throw error
      }
      return { ok: true, value: { clientMessageId } }
    },
    replay: (_ctx, _outcome, receipt) =>
      receipt?.kind === 'journal-row' ? { clientMessageId } : null
  })
}
