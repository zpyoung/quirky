// What starting a stalled chat fresh carries between the host that owns the chat and the clients
// that show it: what the new chat is given, what stays behind, and what became of the start.

import { z } from 'zod'
import { openEnum } from './zod-salvage'

/** The words of a new chat's first message when the person adds none of their own. */
export const FRESH_START_FIRST_MESSAGE = 'Start fresh on this request.'
export const FRESH_START_NOTE_LIMIT = 4_000

const FRESH_START_ITEM_KINDS = [
  'request',
  'message',
  'steering',
  'goal',
  'pin',
  'workspace',
  'check',
  'file',
  'attempt',
  'claim'
] as const
export type FreshStartItemKind = (typeof FRESH_START_ITEM_KINDS)[number]

/** `verified`: Quirky has a result for the present files. `failed`: the same, and it is a failure.
 *  `open`: nothing says it holds for them. `unverified`: only the earlier attempt says so. */
const FRESH_START_ITEM_STANDINGS = [
  'approved',
  'verified',
  'failed',
  'open',
  'missing',
  'unverified'
] as const
export type FreshStartItemStanding = (typeof FRESH_START_ITEM_STANDINGS)[number]

export type FreshStartItem = {
  id: string
  kind: FreshStartItemKind
  text: string
  standing: FreshStartItemStanding
  /** Of a goal or a pin. */
  revision?: string
  /** The start waits for a new approval when this one changes. */
  required?: boolean
}

/** Whether a client shows an item's start and lets the person open the rest. */
export const isLongFreshStartItem = ({ text }: FreshStartItem): boolean =>
  text.length > 240 || text.split('\n', 4).length > 3

const FRESH_START_LEFT_KINDS = [
  'agent-messages',
  'tool-calls',
  'unsent-messages',
  'older-messages',
  /** Of messages too long to carry whole. */
  'cut-characters',
  'suggested-pins',
  'unfinished-calls',
  /** Of agents this one had handed tasks to. */
  'specialist-answers'
] as const
export type FreshStartLeftKind = (typeof FRESH_START_LEFT_KINDS)[number]
export type FreshStartLeft = { kind: FreshStartLeftKind; count: number }

/** What a plugin held the old chat to and the new one is free of. `isolation`: working without the
 *  person's own settings. */
const FRESH_START_ENDING_LIMITS = ['time', 'cost', 'isolation'] as const
export type FreshStartEndingLimit = (typeof FRESH_START_ENDING_LIMITS)[number]

const FRESH_START_REFUSALS = [
  /** Not what the preview showed. */
  'changed',
  'nothing-asked',
  /** This chat's agent can't be started fresh. */
  'unsupported',
  /** Only a person may start one. */
  'person-only',
  /** The earlier agent's end couldn't be proven, so a second one may not work beside it. */
  'agent-running',
  'create-failed',
  'unavailable',
  /** A reason from a newer host. */
  'unrecognized'
] as const
export type FreshStartRefusal = (typeof FRESH_START_REFUSALS)[number]
const Refusal = openEnum(FRESH_START_REFUSALS, 'unrecognized')

/** Automatic corrections the request has left, for a chat whose agent may be asked for one. */
type FreshStartCorrections = { remaining: number; costUnknown?: boolean }

export type FreshStartPreview =
  | {
      ok: true
      /** Names exactly the words, revisions and named files that were shown. */
      previewId: string
      /** The chat this request was already started fresh in. */
      startedAs?: string
      isWorking: boolean
      kept: FreshStartItem[]
      left: FreshStartLeft[]
      endingLimits?: FreshStartEndingLimit[]
      corrections?: FreshStartCorrections
    }
  | { ok: false; reason: FreshStartRefusal }

const ItemSchema: z.ZodType<FreshStartItem> = z.object({
  id: z.string(),
  kind: openEnum(FRESH_START_ITEM_KINDS, 'message'),
  text: z.string(),
  standing: openEnum(FRESH_START_ITEM_STANDINGS, 'unverified'),
  revision: z.string().optional(),
  required: z.boolean().optional()
})

const KNOWN_LEFT_KINDS: ReadonlySet<string> = new Set(FRESH_START_LEFT_KINDS)
const isKnownLeft = (left: { kind: string; count: number }): left is FreshStartLeft =>
  KNOWN_LEFT_KINDS.has(left.kind)

const KNOWN_ENDING_LIMITS: ReadonlySet<string> = new Set(FRESH_START_ENDING_LIMITS)
const isKnownEndingLimit = (limit: string): limit is FreshStartEndingLimit =>
  KNOWN_ENDING_LIMITS.has(limit)

export const FreshStartPreviewSchema: z.ZodType<FreshStartPreview> = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    previewId: z.string(),
    startedAs: z.string().optional(),
    isWorking: z.boolean(),
    kept: z.array(ItemSchema),
    left: z
      .array(z.object({ kind: z.string(), count: z.number().int().nonnegative() }))
      .transform((left) => left.filter(isKnownLeft)),
    endingLimits: z
      .array(z.string())
      .transform((limits) => limits.filter(isKnownEndingLimit))
      .optional(),
    corrections: z
      .object({ remaining: z.number().int().nonnegative(), costUnknown: z.boolean().optional() })
      .optional()
  }),
  z.object({ ok: z.literal(false), reason: Refusal })
])

export type FreshStartResult =
  | {
      ok: true
      sessionId: string
      agent: string
      /** It had been started before, by this press or another. */
      existing?: boolean
    }
  | { ok: false; reason: FreshStartRefusal }

export const FreshStartResultSchema: z.ZodType<FreshStartResult> = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    sessionId: z.string(),
    agent: z.string(),
    existing: z.boolean().optional()
  }),
  z.object({ ok: z.literal(false), reason: Refusal })
])
