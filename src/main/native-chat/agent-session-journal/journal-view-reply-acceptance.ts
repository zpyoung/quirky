// A person's answer to a view accepted in ONE transaction: the view's row holding the answer, the
// message that carries it to the agent (sent now, or a card behind the work in flight), and the
// command receipt. An answer without its message, or a message without its answer, is never on disk.

import type { AgentSessionJournalIdentity } from '../../../shared/agent-session-journal-types'
import { USER_MESSAGE_SOURCE } from '../../../shared/agent-session-message-source'
import type { JournalResolvedItem } from './journal-item-appender'
import type { JournalQueuedMessages } from './journal-queued-messages'
import type { JournalReducerState } from './journal-reducer'
import {
  journalDispatchRowBuilder,
  journalItemRowBuilder,
  journalSubmissionRowBuilder
} from './journal-row-builders'
import type { JournalRow } from './journal-row-schema'
import {
  composeJournalOperationReceipts,
  type JournalOperationReceipt,
  type JournalRowWriter
} from './journal-row-writer'
import type { JournalItemAppendOptions, JournalSubmissionInput } from './journal-store-contracts'
import type { QueuedMessageRow } from './queued-message-table'

export type JournalViewReplyAcceptanceInput = {
  /** The view holding its answer, read at the write's own turn in the queue. Throws when the view
   *  takes none any more, which writes nothing. */
  answer: () => JournalResolvedItem
  row: JournalItemAppendOptions
  message: Pick<
    JournalSubmissionInput,
    'clientMessageId' | 'payloadFingerprint' | 'body' | 'options'
  >
  /** `send`: the delivery loop hands it over. `in-place`: shown and taken where it stands, with no
   *  hand-over. `queue`: a card of this host process, sent once the work in flight ends. */
  delivery:
    | { kind: 'send' | 'in-place' }
    | {
        kind: 'queue'
        hostInstance: string
        /** The agent `message.options` were captured for. */
        optionsAgent: NonNullable<QueuedMessageRow['optionsAgent']>
        agent?: QueuedMessageRow['agent']
      }
}

export class JournalViewReplyAcceptor {
  constructor(
    private readonly deps: {
      writer: Pick<JournalRowWriter, 'enqueueRows'>
      state: () => JournalReducerState
      identity: AgentSessionJournalIdentity
      cards: Pick<JournalQueuedMessages, 'holdInTransaction'>
    }
  ) {}

  async accept(
    { answer, row, message, delivery }: JournalViewReplyAcceptanceInput,
    receipt: JournalOperationReceipt
  ): Promise<void> {
    const { identity, state, writer } = this.deps
    await writer.enqueueRows(
      () => {
        const answered = answer()
        const view = journalItemRowBuilder(state, answered.identity, answered.body, row)
        if (delivery.kind === 'queue') {
          return [view]
        }
        const { fence } = row
        const submission: JournalSubmissionInput = {
          ...message,
          fence,
          // A person's own send, so one a restart or a close cuts short is kept as a card.
          origin: 'client',
          source: USER_MESSAGE_SOURCE,
          ...(delivery.kind === 'send' ? { handoverRecorded: true as const } : {})
        }
        const sent = journalSubmissionRowBuilder(state, identity, submission)
        return delivery.kind === 'send'
          ? [view, sent]
          : [
              view,
              sent,
              journalDispatchRowBuilder(state, {
                clientMessageId: message.clientMessageId,
                fence,
                state: 'accepted',
                providerIdentity: null
              })
            ]
      },
      delivery.kind === 'queue'
        ? composeJournalOperationReceipts(this.card(message, delivery), receipt)
        : receipt,
      (written: readonly JournalRow[]) => written.find((each) => each.kind === 'submission')
    )
  }

  private card(
    message: JournalViewReplyAcceptanceInput['message'],
    {
      hostInstance,
      optionsAgent,
      agent
    }: Extract<JournalViewReplyAcceptanceInput['delivery'], { kind: 'queue' }>
  ): JournalOperationReceipt {
    const { cards, state } = this.deps
    const { clientMessageId, payloadFingerprint, ...content } = message
    return {
      write: (db) => {
        const { epoch, lastSequence } = state()
        const held = cards.holdInTransaction(db, {
          card: {
            ...content,
            messageId: clientMessageId,
            fingerprint: payloadFingerprint,
            hostInstance,
            queuedAt: { epoch, sequence: lastSequence },
            optionsAgent,
            ...(agent ? { agent } : {})
          },
          positions: []
        })
        if (!held) {
          throw new Error('journal_view_reply_card_exists')
        }
      },
      committed: () => undefined
    }
  }
}
