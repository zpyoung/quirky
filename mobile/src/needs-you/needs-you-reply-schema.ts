import { z } from 'zod'
import { inboxItemShape } from '../../../src/shared/avatar/avatar-schema'
import { needsYouItemView, type NeedsYouItem } from '../../../src/shared/needs-you/needs-you-types'
import { needsYouAnswerDeliverySchema } from '../../../src/shared/needs-you/needs-you-schema'

const hostItemSchema = z.looseObject({
  ...inboxItemShape,
  answerDelivery: needsYouAnswerDeliverySchema
})

const frameSchema = z.union([
  z.looseObject({ type: z.literal('ready'), cursor: z.string() }),
  z.looseObject({ type: z.literal('item'), item: hostItemSchema, cursor: z.string() }),
  z.looseObject({ type: z.literal('gap') }),
  z.looseObject({ type: z.literal('end') }),
  z.looseObject({ type: z.literal('error'), message: z.string().optional() })
])

export type NeedsYouFrameRead =
  | { type: 'ready'; cursor: string }
  | { type: 'item'; item: NeedsYouItem; cursor: string }
  | { type: 'gap' }
  | { type: 'end' }
  | { type: 'error'; message: string | null }

/**
 * One `needsYou.subscribe` frame, or null for anything this phone cannot read. The item's group,
 * answer shape and count come from the shared view function rather than the wire, so a host one
 * build behind or ahead still agrees with this phone on what counts.
 */
export function readNeedsYouFrame(data: unknown): NeedsYouFrameRead | null {
  const parsed = frameSchema.safeParse(data)
  if (!parsed.success) {
    return null
  }
  const frame = parsed.data
  switch (frame.type) {
    case 'ready':
      return { type: 'ready', cursor: frame.cursor }
    case 'item':
      return { type: 'item', item: needsYouItemView(frame.item), cursor: frame.cursor }
    case 'gap':
      return { type: 'gap' }
    case 'end':
      return { type: 'end' }
    case 'error':
      return { type: 'error', message: frame.message ?? null }
  }
}

export const needsYouSnapshotResultSchema = z.looseObject({
  items: z.array(hostItemSchema),
  hostLabel: z.string().optional()
})

export const needsYouItemResultSchema = z.looseObject({ item: hostItemSchema })

export const needsYouClearResultSchema = z.looseObject({ cleared: z.number() })

/** The item an `item_already_resolved` refusal carries, so a late answer can say who beat it. */
export function readResolvedItemFromError(data: unknown): NeedsYouItem | null {
  if (typeof data !== 'object' || data === null || !('item' in data)) {
    return null
  }
  const parsed = hostItemSchema.safeParse(data.item)
  return parsed.success ? needsYouItemView(parsed.data) : null
}
