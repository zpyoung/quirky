import {
  queueBatchBodyEligible,
  type AgentSessionQueueBatchEntry,
  type AgentSessionQueueBatchResult
} from '../../../shared/agent-session-queue-batch'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import { agentSessionOperationKey } from '../../../shared/agent-session-operation-ledger'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../shared/agent-session-wire'
import { SendBody } from '../../../shared/rpc-contract/structured-agent-session-message-params'
import { agentSessionSendBodyFingerprint } from '../../../shared/structured-agent-session-send-mutation'
import { structuralValuesEqual } from '../../../shared/structural-value-equality'
import { QueuedMessageNotConsumableError } from '../agent-session-journal/queued-message-consume-error'
import {
  isUnsettledQueuedMessage,
  type QueuedMessageRow
} from '../agent-session-journal/queued-message-table'
import { contextStructuredAgentSessionCurrentWork } from './structured-agent-session-current-work'
import type { StructuredAgentSessionCaller } from './structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { journalRowReceiptResult } from './structured-agent-session-mutation-plans'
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

function combinedBody(rows: readonly QueuedMessageRow[]): AgentJournalMessageItem | null {
  const blocks: AgentJournalMessageItem['blocks'] = []
  const skills = new Map<string, NonNullable<AgentJournalMessageItem['skills']>[number]>()
  for (const [index, { body }] of rows.entries()) {
    const heading = `${index === 0 ? '' : '\n\n---\n\n'}Queued #${index + 1}\n\n`
    const first = body.blocks[0]
    if (first?.type === 'text') {
      blocks.push({ type: 'text', text: heading + first.text }, ...body.blocks.slice(1))
    } else {
      blocks.push({ type: 'text', text: heading }, ...body.blocks)
    }
    for (const skill of body.skills ?? []) {
      skills.set(skill.name, skill)
    }
  }
  const parsed = SendBody.safeParse({
    kind: 'message',
    role: 'user',
    blocks,
    ...(skills.size ? { skills: [...skills.values()] } : {})
  })
  return parsed.success ? parsed.data : null
}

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
    commandReceipt: { result: (row) => journalRowReceiptResult(row, 'submission') },
    run: async (ctx) => {
      const record = context.deps.store.getRecord(ctx.sessionId)
      const work = contextStructuredAgentSessionCurrentWork(ctx)
      if (structuredQueueHold({ record, work }) !== null) {
        return invalid('Wait for the conversation to be idle before sending the queue.')
      }
      const queue = ctx.journal.queuedMessages
      const rows = queue.list().filter(isUnsettledQueuedMessage)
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
      if (rows.some((row) => !structuralValuesEqual(rows[0]?.options, row.options))) {
        return invalid('The queued messages use different agent settings.')
      }
      const body = combinedBody(rows)
      if (!body) {
        return invalid('The queued messages exceed the limits for one message.')
      }
      const options = rows[0]?.options
      try {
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
