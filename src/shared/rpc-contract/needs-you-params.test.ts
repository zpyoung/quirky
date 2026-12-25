import { describe, expect, it } from 'vitest'
import { needsYouItemSchema } from './needs-you-params'

const item = {
  id: 'itm_1',
  kind: 'approval',
  source: { kind: 'plugin-approval', id: 'approval-1' },
  originalText: 'Ship it?',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'approval-1',
  directNotice: null,
  hostId: 'local',
  remoteItemId: null,
  summary: null,
  deadlineAt: 0,
  state: 'resolved',
  batchId: null,
  settledBy: null,
  createdAt: 1,
  updatedAt: 1,
  group: 'blocking',
  answerShape: 'approve-reject',
  counted: false,
  waitStartAt: 1
}

describe('needsYouItemSchema', () => {
  it('degrades what a newer host adds instead of throwing', () => {
    const parsed = needsYouItemSchema.parse({
      ...item,
      kind: 'newer-kind',
      resolution: { by: 'you', reason: 'newer-reason', at: 1 },
      answerDelivery: 'queued'
    })

    expect(parsed).toMatchObject({
      kind: 'ask',
      resolution: { reason: 'answered' },
      answerDelivery: 'unconfirmed'
    })
  })
})
