import { createHash } from 'node:crypto'
import { canonicalJson } from '../../packages/plugin-sdk/canonical-json'
import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { TracePrice } from '../../shared/trace-cost'
import * as claude from '../claude-usage/claude-model-pricing'
import { LONG_CONTEXT_THRESHOLD_TOKENS, MODEL_PRICING } from '../codex-usage/codex-model-pricing'
import { estimateCostUsd as estimateCodexCostUsd } from '../codex-usage/codex-usage-cost-estimate'

export type UsageEvent = Extract<TrajectoryEvent, { type: 'usage' }>

type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number }
type PriceTable = {
  name: string
  version: string
  estimateUsd(model: string, counts: Counts): number | null
}

/** What Pi-Bolt says of a running total. A killed process never replaces it with the final one. */
const IN_PROGRESS = 'request_in_progress'

export const hasFinalUsage = ({ coverage }: UsageEvent): boolean =>
  !coverage.missing.includes(IN_PROGRESS)

const MICROS_PER_DOLLAR = 1_000_000

/** Changes with any price in the table, so an estimate says which prices it was made with. */
const versionOf = (table: unknown): string =>
  createHash('sha256').update(canonicalJson(table)).digest('hex').slice(0, 12)

const CLAUDE_TABLE: PriceTable = {
  name: 'quirky-claude-list',
  version: versionOf(claude.MODEL_PRICING),
  estimateUsd(model, { input, output, cacheRead, cacheWrite }) {
    const turn = {
      inputTokens: input - cacheRead - cacheWrite,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      // Nothing says how long a write was to last, so it gets the lower, five-minute price.
      cacheWrite1hTokens: 0
    }
    const longContext = claude.longContextTurnTokens(model, turn)
    return claude.estimateCostUsd(model, longContext ? { ...turn, longContext } : turn)
  }
}

const CODEX_TABLE: PriceTable = {
  name: 'quirky-openai-list',
  version: versionOf({ prices: MODEL_PRICING, longContextOver: LONG_CONTEXT_THRESHOLD_TOKENS }),
  estimateUsd(model, { input, output, cacheRead }) {
    const isLong = input > LONG_CONTEXT_THRESHOLD_TOKENS
    return estimateCodexCostUsd(model, {
      inputTokens: input,
      cachedInputTokens: cacheRead,
      outputTokens: output,
      longContextInputTokens: isLong ? input : 0,
      longContextCachedInputTokens: isLong ? cacheRead : 0,
      longContextOutputTokens: isLong ? output : 0
    })
  }
}

/** The tables hold these providers' own list prices, which a reseller need not charge. */
const TABLES = new Map([
  ['anthropic', CLAUDE_TABLE],
  ['openai', CODEX_TABLE],
  ['openai-codex', CODEX_TABLE]
])

function reportedCounts({ input, output, cacheRead, cacheWrite }: UsageEvent['tokens']) {
  return typeof input === 'number' &&
    typeof output === 'number' &&
    typeof cacheRead === 'number' &&
    typeof cacheWrite === 'number' &&
    cacheRead + cacheWrite <= input
    ? { input, output, cacheRead, cacheWrite }
    : null
}

/** The provider's charge, else an estimate that names its price table, else unknown. */
export function priceOf(event: UsageEvent): Known<TracePrice> {
  if (!hasFinalUsage(event)) {
    return { unknown: IN_PROGRESS }
  }
  const { cost, model, tokens, provenance } = event
  const said = isTrajectoryUnknown(cost) ? null : cost
  if (said?.quality === 'reported') {
    return { currency: said.currency, micros: Number(said.micros), basis: { kind: 'charge' } }
  }
  const counts = reportedCounts(tokens)
  const named = isTrajectoryUnknown(model) ? null : model
  const table = typeof named?.provider === 'string' ? TABLES.get(named.provider) : undefined
  const dollars = named && table && counts ? table.estimateUsd(named.id, counts) : null
  if (table && dollars !== null) {
    const { name, version } = table
    return {
      currency: 'USD',
      micros: Math.round(dollars * MICROS_PER_DOLLAR),
      basis: { kind: 'estimate', table: { name, version } }
    }
  }
  if (said?.quality === 'estimated') {
    const { producer, producerVersion } = provenance
    return {
      currency: said.currency,
      micros: Number(said.micros),
      basis: { kind: 'estimate', table: { name: producer, version: producerVersion } }
    }
  }
  if (said) {
    return { unknown: 'partial_charge' }
  }
  return { unknown: counts ? 'no_price' : 'usage_not_reported' }
}
