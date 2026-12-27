/** What Observe can say about the cost and prompt reuse of one agent in one project, or in one chat.
 *  Every number is a provider's charge, an estimate that names its price table, or unknown. */

import type { Known, TrajectoryModel } from '../packages/plugin-sdk/trajectory'
import type { TraceObservationRefusal } from './trace-observation'

export const TRACE_COST_METHOD = 'traceObservation.cost' as const

/** Raise it when the same events would give another number of avoidable tokens. */
export const AVOIDABLE_TOKEN_RULE = 1

export const CHARACTERS_PER_TOKEN = 4

export type TraceTokenKind = 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'reasoning'

/** `input` includes both cache counts, and `output` includes reasoning. */
type TraceRequestTokens = Record<TraceTokenKind, Known<number>>

export type TraceTokenSum = {
  /** Null when no request reported it, which is not zero. */
  tokens: number | null
  /** Requests that didn't report all of it, so the sum can be too low by an unknown amount. */
  unknownRequests: number
}

export type TracePriceBasis =
  | { kind: 'charge' }
  | { kind: 'estimate'; table: { name: string; version: Known<string> } }

export type TracePrice = { currency: string; micros: number; basis: TracePriceBasis }

/** Charges and estimates, and two price tables, are never added together. */
export type TracePriceSum = TracePrice & { requests: number }

export type TraceSpend = {
  requests: number
  tokens: Record<TraceTokenKind, TraceTokenSum>
  prices: TracePriceSum[]
  /** `tokens` is their known input and output, null when none is known. */
  unpriced: { requests: number; tokens: number | null }
  /** Input read from the provider's cache, from 0 to 1. Only over requests that reported both.
   *  Unknown is `no_input` when all of them did, and `usage_not_reported` otherwise. */
  cacheReadRatio: Known<number>
}

/** A child is a run of its own, numbered in the order they first spent something. */
export type TraceActor = { kind: 'main' } | { kind: 'child'; number: number }

/** What differs from the request before, in the order a provider reads a prompt. */
export type TraceCacheChange =
  | 'model'
  | 'tool_order'
  | 'tools'
  | 'system_time'
  | 'system'
  | 'pins'
  | 'compaction'
  | 'conversation'

export type TraceCacheReading =
  /** Nothing to compare with, or the provider held nothing from the request before. */
  | { state: 'first' | 'nothing_held' }
  | { state: 'unknown'; reason: string }
  | { state: 'kept'; held: number }
  | {
      state: 'lost'
      /** What the request before read from and wrote to the cache. */
      held: number
      /** How much of that this request didn't read back. */
      lost: number
      /** The first thing that changed. It coincides with the loss, which doesn't prove the cause. */
      explanation: Known<TraceCacheChange>
      alsoChanged: TraceCacheChange[]
      /** For a changed conversation, how many messages from the start stayed the same. */
      sameMessages: number | null
      /** Between the ends of the two requests. */
      elapsedMs: Known<number>
    }

/** Work between a request and the one before it. */
export type TraceOperation = {
  kind: 'tool' | 'child' | 'compaction'
  /** Null for a tool whose name isn't public. */
  name: string | null
  count: number
}

export type TraceRequest = {
  id: string
  at: Known<string>
  /** Turns count from 1 in the order they first appear. Null is outside any turn. */
  turn: Known<number | null>
  actor: TraceActor
  /** `child-total` is one number for all a child did, whose own requests aren't here. `child-rest` is
   *  what such a number has beyond the requests that are. */
  purpose: 'answer' | 'compaction' | 'child-total' | 'child-rest'
  retry: boolean
  model: Known<TrajectoryModel>
  /** False while only a running total is here. Its tokens are the least it used, without a price. */
  isFinished: boolean
  tokens: TraceRequestTokens
  /** Unknown as `TRACE_PRICED_WITH_CHILD` when a price for the whole child pays for it. */
  price: Known<TracePrice>
  /** Input compared with the request before. Null for the first. */
  inputGrowth: Known<number> | null
  after: TraceOperation[]
  cache: TraceCacheReading
  /** An estimate from the text at the start that is the same as in the request that `cache` compares
   *  with, or in the one before when it compares none. It isn't a cache hit. */
  sameStartTokens: Known<number> | null
}

export type TraceRepeatedReads = {
  rule: number
  /** File reads whose content was compared. */
  compared: number
  /** Reads that say nothing about their content. */
  notRecorded: number
  /** Repeats that sent the same text again while the first copy was still in the context. */
  avoidable: TraceReadSum
  /** The content had changed. */
  revised: TraceReadSum
  /** A compaction had removed the first copy. */
  afterCompaction: TraceReadSum
  /** The first copy had been shortened or left out. */
  afterEviction: TraceReadSum
  /** The repeat itself was shortened or left out before it was sent. */
  leftOut: TraceReadSum
  /** Shortened or left-out outputs that were read back by name. */
  recalled: TraceReadSum
}

/** `tokens` is estimated from characters. */
export type TraceReadSum = { reads: number; tokens: number; unknownSize: number }

export type TraceCostReport = {
  collection: string
  total: TraceSpend
  byModel: { model: Known<TrajectoryModel>; spend: TraceSpend }[]
  byActor: { actor: TraceActor; spend: TraceSpend }[]
  /** Newest first, at most `TRACE_COST_LISTED`. */
  byTurn: { turn: Known<number | null>; spend: TraceSpend }[]
  /** Newest first, at most `TRACE_COST_LISTED`. The sums cover them all. */
  requests: TraceRequest[]
  /** The requests whose input grew most over the one before, largest first. */
  largestIncreases: TraceRequest[]
  /** The newest requests that read less from the cache than the one before left there. */
  recentLosses: TraceRequest[]
  cache: {
    /** Requests whose cache use could be compared with the one before. */
    compared: number
    losses: number
    lostTokens: number
    unknown: number
    explanations: { change: TraceCacheChange | null; losses: number; lostTokens: number }[]
  }
  repeatedReads: TraceRepeatedReads
  /** Children whose usage nobody reported, so no sum includes them. */
  childrenNotReported: number
  /** Totals of children that say no more than the children's own requests do. */
  childTotalsLeftOut: number
  /** Turns that were under way when collection began, so what they did before isn't here. */
  turnsPartlyCollected: number
  /** Recorded answers handed back. Nothing was billed for them. */
  replays: number
  /** What the history lacks, so the sums can be too low. */
  coverage: { refused: number; removed: number; missing: number }
  /** Shadow retention advice after compaction, only when the person opted in. Never applied
   *  to live model inputs; absent or null when shadow mode is off. */
  retention?: TraceRetentionAdvice | null
}

/** What compaction should retain, from trajectory evidence. Shadow only: shown, never applied. */
export type TraceRetentionAdvice = {
  suggestion: 'keep_reference' | 'summarize' | 'defer_eviction' | 'fresh_handoff' | 'none'
  reasons: string[]
  missing: string[]
  evidenceIds: string[]
  projectedTokens: Known<number>
  /** Millionths of the projection's currency; null when no price could be derived. */
  projectedMicros: number | null
  /** How the actual post-compaction history compares with the advice. */
  comparison: { verdict: 'supported' | 'contradicted' | 'unknown'; notes: string[] } | null
  /** Offline shadow replay at the last compaction, compared with what happened and with replayed Observe/Advise. */
  shadowReplay?: {
    proposed: string | null
    reason: string | null
    takenAction: string | null
    takenBy: string | null
    nextStatus: 'passed' | 'failed' | null
    guidance: {
      matched: number
      agreed: number
      disagreed: number
      pairs: { shadow: string; mode: string; step: string; count: number }[]
    } | null
    model: string | null
    /** FAB-73 verified-recovery cards considered from the prefix; null when none were eligible. */
    retrieval: { candidates: number; verified: number; applicable: number } | null
    missing: string[]
  } | null
  compactions: number
  windowEvents: number
}

/** Such a request isn't unpriced, because the sums have its price. */
export const TRACE_PRICED_WITH_CHILD = 'priced_with_child'

export const TRACE_COST_LISTED = 100
/** How many requests `largestIncreases` and `recentLosses` name. */
export const TRACE_COST_NAMED = 5

const MICROS = 1_000_000

/** Four decimals, because one request often costs less than a cent. */
export const traceAmount = ({
  currency,
  micros
}: Pick<TracePrice, 'currency' | 'micros'>): string => `${(micros / MICROS).toFixed(4)} ${currency}`

/** `not-observed` is for one chat only. A project without a grant is refused, as when it is read. */
export type TraceCostAnswer =
  | { status: 'report'; report: TraceCostReport }
  | { status: 'not-observed'; reason: TraceObservationRefusal }
