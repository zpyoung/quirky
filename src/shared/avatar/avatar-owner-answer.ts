import { z } from 'zod'
import type { InboxItem, OwnerAnswerDelivery } from './avatar-types'

/** An item as a store holds it. */
export type StoredInboxItem = InboxItem & { ownerAnswer?: OwnerAnswerDelivery }

const ownerAnswerSchema: z.ZodType<OwnerAnswerDelivery, unknown> = z.union([
  z.looseObject({
    state: z.literal('pending'),
    deliveryId: z.string(),
    operationId: z.string(),
    questionDigest: z.string(),
    optionsDigest: z.string(),
    optionId: z.string().nullable(),
    text: z.string().nullable(),
    actor: z.string(),
    decidedAt: z.number()
  }),
  z.looseObject({
    state: z.enum(['acknowledged', 'read', 'expired', 'superseded']),
    deliveryId: z.string(),
    at: z.number()
  })
])

/** A stored item as every reader sees it: the accepted answer stays with the store that holds it. */
export function withoutOwnerAnswer(item: InboxItem): InboxItem {
  if (!('ownerAnswer' in item)) {
    return item
  }
  const { ownerAnswer: _private, ...rest } = item
  return rest
}

/** The accepted answer a stored item carries. A malformed value reads as none. */
export function ownerAnswerOf(item: InboxItem): OwnerAnswerDelivery | undefined {
  return 'ownerAnswer' in item ? ownerAnswerSchema.safeParse(item.ownerAnswer).data : undefined
}
