import { z } from 'zod'
import { openEnum } from '../zod-salvage'
import {
  NEEDS_YOU_ANSWERER_VALUES,
  NEEDS_YOU_RESOLUTION_REASON_VALUES,
  NEEDS_YOU_SURFACE_VALUES,
  type NeedsYouResolution,
  type NeedsYouSurface
} from './needs-you-types'

/** Strict where hosts and clients are the same build: params name a surface exactly. */
export const needsYouSurfaceParamSchema: z.ZodType<NeedsYouSurface> =
  z.enum(NEEDS_YOU_SURFACE_VALUES)

export const needsYouAnswerDeliverySchema = openEnum(
  ['pending', 'acknowledged', 'unconfirmed'],
  'unconfirmed'
).optional()

/**
 * A resolution as stored and mirrored. A value a newer build added reads as the nearest plain one
 * (the source, the desktop, an answer), so an older reader still lists the item.
 */
export const needsYouResolutionSchema: z.ZodType<NeedsYouResolution, unknown> = z.looseObject({
  by: openEnum(NEEDS_YOU_ANSWERER_VALUES, 'source'),
  surface: openEnum(NEEDS_YOU_SURFACE_VALUES, 'desktop').optional(),
  ruleId: z.string().optional(),
  answerLabel: z.string().optional(),
  reason: openEnum(NEEDS_YOU_RESOLUTION_REASON_VALUES, 'answered').optional(),
  at: z.number()
})
