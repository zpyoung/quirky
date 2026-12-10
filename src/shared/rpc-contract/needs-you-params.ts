import { z } from 'zod'
import { inboxItemSchema } from '../avatar/avatar-schema'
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

/** An item as a host sends it: the stored item plus the fields every surface must agree on. */
export const needsYouItemSchema: z.ZodType<NeedsYouItem, unknown> = z.intersection(
  inboxItemSchema,
  z.looseObject({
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

export const NeedsYouAnswerParams = z
  .object({
    itemId: NonEmpty,
    optionId: NonEmpty.optional(),
    /** A note, or the reason a floor item is rejected with. */
    text: z.string().min(1).optional(),
    /** A native chat's structured question answers, including multi-select and typed replies. */
    answers: StructuredQuestionAnswers.optional(),
    surface: Surface
  })
  .strict()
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
