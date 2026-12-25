import { describe, expect, it } from 'vitest'
import {
  needsYouItemResultSchema,
  needsYouSnapshotResultSchema,
  readNeedsYouFrame,
  readResolvedItemFromError
} from './needs-you-reply-schema'

const newer = {
  id: 'itm_1',
  kind: 'newer-kind',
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
  resolution: { by: 'you', reason: 'newer-reason', at: 1 },
  answerDelivery: 'queued'
}

const degraded = {
  kind: 'ask',
  resolution: { reason: 'answered' },
  answerDelivery: 'unconfirmed'
}

describe('phone replies from a newer host', () => {
  it('degrades unknown values on every path instead of throwing', () => {
    expect(readNeedsYouFrame({ type: 'item', item: newer, cursor: 'run:1' })).toMatchObject({
      item: degraded
    })
    expect(needsYouSnapshotResultSchema.parse({ items: [newer] }).items).toMatchObject([degraded])
    expect(needsYouItemResultSchema.parse({ item: newer }).item).toMatchObject(degraded)
    expect(readResolvedItemFromError({ item: newer })).toMatchObject(degraded)
  })
})
