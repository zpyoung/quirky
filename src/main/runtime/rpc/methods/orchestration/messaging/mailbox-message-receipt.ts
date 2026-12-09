import type { MessageRow } from '../../../../orchestration/types'
import type { MailboxDeliveryBatch } from '../../../../orchestration/db/messages/role-mailbox-delivery'
import { formatMessageBanner } from '../../../../orchestration/formatter'

// Why: read/sequence and the pointer_* and sender_pane_key columns are delivery plumbing
// the runtime owns. Publishing them made a caller treat internal state as mailbox truth.
const INTERNAL_MESSAGE_COLUMNS = [
  'read',
  'sequence',
  'sender_pane_key',
  'pointer_enter_pending',
  'pointer_pty_id',
  'pointer_process_incarnation'
] as const

export type MailboxMessageReceipt = Omit<MessageRow, (typeof INTERNAL_MESSAGE_COLUMNS)[number]>

export function exposeMessage(message: MessageRow): MailboxMessageReceipt {
  return exposeMessages([message])[0]!
}

export function exposeMessages(messages: MessageRow[]): MailboxMessageReceipt[] {
  return messages.map((message) => {
    const exposed: Partial<MessageRow> = { ...message }
    for (const column of INTERNAL_MESSAGE_COLUMNS) {
      delete exposed[column]
    }
    return exposed as MailboxMessageReceipt
  })
}

export function deliveryReceipt(
  mailbox: { runId: string; dispatchId?: string },
  batch: MailboxDeliveryBatch | undefined,
  acknowledged: string | undefined,
  format: boolean
) {
  const messages = batch?.messages ?? []
  return {
    ...mailbox,
    deliveryId: batch?.delivery.id ?? null,
    ...(batch ? { deliveryAcknowledged: batch.delivery.status === 'acknowledged' } : {}),
    messages: exposeMessages(messages),
    count: messages.length,
    replayed: batch?.replayed ?? false,
    acknowledged: acknowledged ?? null,
    timedOut: false,
    cancelled: false,
    connectionLost: false,
    ...(format ? { formatted: messages.map(formatMessageBanner).join('\n\n') } : {})
  }
}

export function acknowledgedOnlyReceipt(
  mailbox: { runId: string; dispatchId?: string },
  acknowledged: string
) {
  return deliveryReceipt(mailbox, undefined, acknowledged, false)
}

export function handsOverBatch(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'deliveryAcknowledged' in result &&
    result.deliveryAcknowledged === true
  )
}
