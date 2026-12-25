import { z } from 'zod'
import { openEnum } from '../zod-salvage'
import {
  VIEW_DECISION_MODES,
  VIEW_INTERACTION_VERSION,
  VIEW_REPLY_DELIVERIES,
  VIEW_REPLY_REFUSAL_REASONS,
  type AcceptedViewReply,
  type StoredViewInteraction,
  type ViewInteractionState,
  type ViewReplyResult
} from './view-interaction-types'

/** How an interaction and its reply are read back from the journal and the wire. */

export const AcceptedViewReplySchema: z.ZodType<AcceptedViewReply> = z.object({
  viewVersion: z.number().int().positive(),
  messageId: z.string().min(1),
  actionId: z.string().min(1),
  actionLabel: z.string().min(1),
  fields: z.array(
    z.object({
      id: z.string().min(1),
      question: z.string(),
      value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
      optionLabels: z.array(z.string()).optional()
    })
  )
})

/** One schema for both, so an unreadable reply makes the view passive rather than open again. */
export const StoredViewInteractionSchema: z.ZodType<StoredViewInteraction> = z.object({
  version: z.literal(VIEW_INTERACTION_VERSION),
  mode: z.enum(VIEW_DECISION_MODES),
  text: z.string().min(1),
  reply: AcceptedViewReplySchema.optional()
})

/** The interaction of a `visual` item, or undefined when this build must treat the view as passive.
 *  Read through this: a journal body is checked for admission but handed on as it was written. */
export function readStoredViewInteraction(value: unknown): StoredViewInteraction | undefined {
  return StoredViewInteractionSchema.safeParse(value).data
}

const AskedTextSchema = z.object({ text: z.string().min(1) })

/** What an interaction asks in words, even one of a version this build cannot answer. */
export function viewInteractionText(value: unknown): string | undefined {
  return AskedTextSchema.safeParse(value).data?.text
}

/** Whether a `visual` item can be answered; null for a passive view. */
export function viewInteractionState(item: {
  version: number
  closed?: boolean
  interaction?: unknown
}): ViewInteractionState | null {
  const interaction = readStoredViewInteraction(item.interaction)
  if (!interaction) {
    return null
  }
  if (interaction.reply) {
    return { status: 'answered', reply: interaction.reply }
  }
  return item.closed === true
    ? { status: 'closed' }
    : { status: 'available', version: item.version }
}

const DeliverySchema = openEnum(VIEW_REPLY_DELIVERIES, 'unconfirmed').optional()

export const ViewReplyResultSchema: z.ZodType<ViewReplyResult> = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    reply: AcceptedViewReplySchema,
    delivery: DeliverySchema,
    replayed: z.boolean()
  }),
  z.object({
    ok: z.literal(false),
    reason: openEnum(VIEW_REPLY_REFUSAL_REASONS, 'unrecognized'),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    reply: AcceptedViewReplySchema.optional(),
    delivery: DeliverySchema,
    message: z.string().optional()
  })
])
