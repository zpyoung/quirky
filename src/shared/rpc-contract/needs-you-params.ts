import { z } from 'zod'
import { inboxItemSchema } from '../avatar/avatar-schema'
import { floorReviewDetailsSchema } from '../needs-you/needs-you-floor-details'
import { needsYouSurfaceParamSchema } from '../needs-you/needs-you-schema'
import { StructuredQuestionAnswers } from './structured-agent-session-params'
import { openEnum } from '../zod-salvage'
import type {
  NeedsYouItem,
  NeedsYouStreamFrame,
  NeedsYouSurface
} from '../needs-you/needs-you-types'

const NonEmpty = z.string().trim().min(1)
const Empty = z.object({}).strict()
const Surface: z.ZodType<NeedsYouSurface> = needsYouSurfaceParamSchema

export const needsYouInboxItemSchema = z.intersection(
  inboxItemSchema,
  z.object({ floorDetails: floorReviewDetailsSchema.optional().catch(undefined) })
)

/** An item as a host sends it: the stored item plus the fields every surface must agree on. */
export const needsYouItemSchema: z.ZodType<NeedsYouItem, unknown> = z.intersection(
  needsYouInboxItemSchema,
  z.object({
    group: openEnum(['blocking', 'update'], 'blocking'),
    answerShape: openEnum(['options', 'approve-reject', 'allow-deny', 'none'], 'none'),
    counted: z.boolean(),
    waitStartAt: z.number()
  })
)

export const needsYouStreamFrameSchema: z.ZodType<NeedsYouStreamFrame, unknown> = z.union([
  z.looseObject({ type: z.literal('ready'), cursor: z.string() }),
  z.looseObject({ type: z.literal('item'), item: needsYouItemSchema, cursor: z.string() }),
  z.looseObject({ type: z.literal('gap') })
])

export const NeedsYouSnapshotParams = Empty
export type NeedsYouSnapshotResult = { items: NeedsYouItem[]; hostLabel: string }

/** `after` is the cursor of the last frame seen; a stale or foreign cursor gets `gap`. */
export const NeedsYouSubscribeParams = z.object({ after: NonEmpty.optional() }).strict()

export const NeedsYouRecentParams = Empty
export type NeedsYouRecentResult = { items: NeedsYouItem[] }

const NeedsYouAnswerFields = {
  optionId: NonEmpty.optional(),
  text: z.string().min(1).optional(),
  answers: StructuredQuestionAnswers.optional(),
  surface: Surface
}

/** The chat supplies the displayed journal identity; the inbox supplies the ledger id. */
const ChatPromptSelector = z.strictObject({
  sessionId: NonEmpty,
  promptId: NonEmpty,
  epoch: NonEmpty,
  revision: z.number().int().positive()
})
export type NeedsYouChatPromptSelector = z.infer<typeof ChatPromptSelector>

export const NeedsYouAnswerParams = z.union([
  z.strictObject({ itemId: NonEmpty, ...NeedsYouAnswerFields }),
  z.strictObject({ chatPrompt: ChatPromptSelector, ...NeedsYouAnswerFields })
])
export type NeedsYouAnswerResult = { item: NeedsYouItem }

export const NeedsYouClearParams = z.union([
  z.object({ itemIds: z.array(NonEmpty).min(1), surface: Surface.optional() }).strict(),
  z.object({ all: z.literal(true), surface: Surface }).strict()
])
export type NeedsYouClearResult = { cleared: number }

export const NeedsYouCancelParams = z.object({ itemId: NonEmpty, surface: Surface }).strict()
export type NeedsYouCancelResult = { item: NeedsYouItem }

/** Wire error codes of `needsYou.*`. */
export const NEEDS_YOU_RPC_ERROR_CODES = [
  'caller_not_allowed',
  'item_not_found',
  'item_already_resolved',
  'item_answer_on_source',
  'item_not_answerable',
  'item_not_cancellable',
  'runtime_unavailable'
] as const
export type NeedsYouRpcErrorCode = (typeof NEEDS_YOU_RPC_ERROR_CODES)[number]
