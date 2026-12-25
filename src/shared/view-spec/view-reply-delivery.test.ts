import { expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../agent-session-journal-types'
import { viewReplyDelivery, type ViewReplyDeliverySource } from './view-reply-delivery'

const ANSWER = 'answer-1'

const handOff = (fields: Partial<AgentJournalSubmission>): AgentJournalSubmission => ({
  clientMessageId: ANSWER,
  fence: 1,
  payloadFingerprint: 'f',
  dispatchState: 'rejected',
  providerItemId: null,
  reason: 'refused',
  submittedAt: 1,
  resolvedAt: 2,
  ...fields
})

const withdrawn = (settledByOp: string | null): ViewReplyDeliverySource => ({
  submissions: [handOff({ clientMessageId: 'hand-off', queuedMessageId: ANSWER })],
  cards: [{ messageId: ANSWER, state: 'withdrawn', settledByOp }]
})

it.each<[string, ViewReplyDeliverySource, string]>([
  ['a card the person deleted', withdrawn('delete-1'), 'canceled'],
  ['a card whose first hand-off the agent turned out to have', withdrawn(null), 'sent'],
  [
    'a refused hand-off whose card a subscriber no longer sees',
    { submissions: withdrawn('delete-1').submissions, cards: [] },
    'canceled'
  ],
  [
    'a refused hand-off whose card is still on its way back',
    {
      submissions: withdrawn(null).submissions,
      cards: [{ messageId: ANSWER, state: 'dispatched', consumedAs: 'hand-off' }]
    },
    'failed'
  ],
  ['a message sent directly and refused', { submissions: [handOff({})], cards: [] }, 'failed'],
  [
    'a card sent together with the one ahead of it',
    {
      submissions: [
        handOff({
          clientMessageId: 'batch',
          queuedMessageId: 'card-ahead',
          dispatchState: 'accepted'
        })
      ],
      cards: [{ messageId: ANSWER, state: 'dispatched', consumedAs: 'batch' }]
    },
    'sent'
  ]
])('%s', (_message, source, delivery) => {
  expect(viewReplyDelivery(ANSWER, source)).toBe(delivery)
})
