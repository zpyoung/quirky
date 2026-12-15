// Versioned list prices Quirky estimates Mercury's API spend with. Every amount is an estimate in
// micro-dollars, never a bill: Anthropic's invoice and the account's credit balance stay the only
// actual figures, and Quirky never reads or claims either.

import {
  MercuryRatesSchema,
  type MercuryBilling,
  type MercuryProvider,
  type MercuryRates
} from '../../shared/mercury-connections'
import type { MercuryModel } from '../../shared/mercury-profiles'
import type { MercuryObservedUsage } from './mercury-spend-gate'

export type MercuryModelPrice = {
  /** Dollars per million tokens. */
  input: number
  output: number
  cacheRead: number
  /** The one-hour cache write, the dearest way an input token can be billed. */
  cacheWrite: number
}

export type MercuryPriceBook = {
  version: string
  currency: 'USD'
  provider: 'anthropic'
  models: Readonly<Record<MercuryModel, MercuryModelPrice>>
}

/** Anthropic first-party list prices as of the version date. Haiku is priced at its long-prompt
 *  tier throughout, since a call's prompt length isn't known until it is billed. */
export const MERCURY_PRICE_BOOK: MercuryPriceBook = {
  version: 'anthropic-list-2026-11-03',
  currency: 'USD',
  provider: 'anthropic',
  models: {
    'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 },
    'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 4 },
    'claude-haiku-5-5': { input: 0.5, output: 2.5, cacheRead: 0.5, cacheWrite: 1 }
  }
}

/** Tokens Anthropic may add around a request (tool-use system prompt and framing). */
const REQUEST_OVERHEAD_TOKENS = 4_096
/** The most tokens one image block may bill once Anthropic resizes it. */
const IMAGE_TOKEN_BOUND = 10_000

export type MercuryCallShape = {
  requestBytes: number
  maxOutputTokens: number
  imageBlocks: number
}

export function mercuryModelPrice(book: MercuryPriceBook, model: string): MercuryModelPrice | null {
  return Object.hasOwn(book.models, model) ? (Reflect.get(book.models, model) ?? null) : null
}

/** Invalid saved prices cannot establish a dollar bound. */
export function parseMercuryRatesJson(json: string | null): MercuryRates | null {
  if (json === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(json)
    return MercuryRatesSchema.safeParse(parsed).data ?? null
  } catch {
    return null
  }
}

export function resolveMercuryGrantPrice(
  book: MercuryPriceBook,
  provider: MercuryProvider | undefined,
  model: string,
  billing: MercuryBilling | undefined
): {
  provider: MercuryProvider
  billingKind: MercuryBilling['kind']
  price: MercuryModelPrice | null
  ratesJson: string | null
  requiresPriceAlways: boolean
} {
  const effectiveProvider: MercuryProvider = provider ?? 'anthropic'
  if (billing?.kind === 'flat') {
    return {
      provider: effectiveProvider,
      billingKind: 'flat',
      price: null,
      ratesJson: null,
      requiresPriceAlways: false
    }
  }
  if (billing?.kind === 'token' && billing.rates !== undefined) {
    const valid = MercuryRatesSchema.safeParse(billing.rates).success
    return {
      provider: effectiveProvider,
      billingKind: 'token',
      price: valid ? billing.rates : null,
      ratesJson: valid ? JSON.stringify(billing.rates) : null,
      requiresPriceAlways: false
    }
  }
  const bookPrice = effectiveProvider === 'anthropic' ? mercuryModelPrice(book, model) : null
  return {
    provider: effectiveProvider,
    billingKind: 'token',
    price: bookPrice,
    ratesJson: null,
    requiresPriceAlways: billing === undefined
  }
}

/**
 * The most one call can cost: each request byte counts as at least one token billed at the
 * dearest input rate, plus overhead and image allowances, plus every output token allowed.
 */
export function mercuryCallBoundMicros(price: MercuryModelPrice, shape: MercuryCallShape): number {
  const inputTokens =
    shape.requestBytes + REQUEST_OVERHEAD_TOKENS + shape.imageBlocks * IMAGE_TOKEN_BOUND
  const inputRate = Math.max(price.input, price.cacheWrite, price.cacheRead)
  return micros(inputTokens, inputRate) + micros(shape.maxOutputTokens, price.output)
}

/** The estimate for usage Anthropic reported, or null when a count it must report is missing. */
export function mercuryUsageMicros(
  price: MercuryModelPrice,
  usage: MercuryObservedUsage
): number | null {
  if (usage.inputTokens === null || usage.outputTokens === null) {
    return null
  }
  return (
    micros(usage.inputTokens, price.input) +
    micros(usage.outputTokens, price.output) +
    micros(usage.cacheReadTokens ?? 0, price.cacheRead) +
    micros(usage.cacheWriteTokens ?? 0, price.cacheWrite)
  )
}

/** Dollars per million tokens times tokens, in whole micro-dollars rounded up. */
function micros(tokens: number, dollarsPerMillion: number): number {
  return Math.ceil(Math.max(0, tokens) * dollarsPerMillion)
}
