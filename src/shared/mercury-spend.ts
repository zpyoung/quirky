// Spending limits for Mercury's direct API calls, as the host that meters them reports them. Every
// amount is Quirky's estimate from list prices in micro-dollars. None of it is an Anthropic bill or
// credit balance, and none of it covers Claude subscription or worker plan usage.

import { z } from 'zod'
import type { MercuryBilling } from './mercury-connections'
import { MercuryProfileTarget } from './mercury-profiles'

/** The host meters Mercury calls and answers `mercurySpend.*`. */
export const MERCURY_SPEND_CAPABILITY = 'mercury-spend.v1' as const

export const MERCURY_SPEND_PERIOD_VALUES = ['day', 'week', 'month'] as const
export type MercurySpendPeriod = (typeof MERCURY_SPEND_PERIOD_VALUES)[number]

/** The most one limit may be: $100,000 in micro-dollars. */
export const MERCURY_SPEND_MAX_LIMIT_MICROS = 100_000_000_000

/** Share of a limit at which Quirky warns before it refuses. */
export const MERCURY_SPEND_WARNING_RATIO = 0.8

/** An assignment's budget as it travels with the assignment: the most it and every child under it
 *  may reserve together, in micro-dollars. A child is narrower when its cap is no larger. */
const BUDGET_REF = /^usd-micros:(0|[1-9][0-9]{0,10})$/

export function mercuryBudgetRef(capMicros: number): string {
  if (
    !Number.isSafeInteger(capMicros) ||
    capMicros < 0 ||
    capMicros > MERCURY_SPEND_MAX_LIMIT_MICROS
  ) {
    throw new Error('A budget is a whole number of micro-dollars within the largest limit.')
  }
  return `usd-micros:${capMicros}`
}

/** The cap a budget reference names, or null for anything that isn't one. */
export function readMercuryBudgetRef(ref: string): number | null {
  const match = BUDGET_REF.exec(ref)
  const cap = match ? Number(match[1]) : Number.NaN
  return Number.isSafeInteger(cap) && cap <= MERCURY_SPEND_MAX_LIMIT_MICROS ? cap : null
}

/** Why the relay refused one call before anything reached Anthropic. */
export const MERCURY_SPEND_REFUSAL_VALUES = [
  'grant-missing',
  'grant-unknown',
  'grant-closed',
  'attribution-mismatch',
  'attempt-reused',
  'call-kind-invalid',
  'parent-missing',
  'limit-reached',
  'parent-limit-reached',
  'no-limit',
  'price-unavailable',
  'bound-unavailable',
  'paused',
  'ledger-unavailable'
] as const
export type MercurySpendRefusal = (typeof MERCURY_SPEND_REFUSAL_VALUES)[number]

/** How a profile's calls are attributed and capped on this host. */
export type MercurySpendMode =
  /** The owner names the admission behind every call; limits are hard and unattended work may run. */
  | 'hard'
  /** The owner can't name its calls, so it may not spend: the relay refuses every call it makes. */
  | 'unmetered'

export type MercurySpendPeriodTotals = {
  period: MercurySpendPeriod
  windowStart: number
  windowEnd: number
  limitMicros: number | null
  /** Estimates for calls that reported usage. */
  settledMicros: number
  /** Settled plus every bound still reserved or left uncertain; what the limit is checked against. */
  projectedMicros: number
  /** Bounds kept for calls that ended without reporting usage. */
  uncertainMicros: number
  uncertainCalls: number
  /** True when one or more token-billed calls in this window ran without known rates. */
  unknownCost?: boolean
  /** Token-billed calls in this window whose cost could not be estimated. */
  unknownCalls?: number
}

export type MercurySpendControls = {
  paused: boolean
  /** Your opt-in for work Mercury runs without a message from you, such as wakes and schedules. */
  unattended: boolean
  /** The most one admission, its retries and its delegated calls may reserve together. */
  turnLimitMicros: number | null
  /** This profile ran on an owner that names every call, so an older owner may no longer run it. */
  hardRequired: boolean
  revision: number
}

export type MercurySpendProfileSummary = {
  profileKey: string
  mode: MercurySpendMode
  controls: MercurySpendControls
  periods: MercurySpendPeriodTotals[]
  /** Whether unattended work may start now: hard mode, your opt-in, a limit (unless flat), and not paused. */
  unattendedReady: boolean
  /** Active connection's billing arrangement when configured. */
  billing?: MercuryBilling
  /** True when the active connection or recorded calls in this summary have unavailable token rates. */
  unknownCost?: boolean
}

export type MercurySpendSummary = {
  currency: 'USD'
  provider: 'anthropic' | 'mixed'
  priceVersion: string
  shared: MercurySpendPeriodTotals[]
  profiles: MercurySpendProfileSummary[]
}

const LimitMicros = z.number().int().min(0).max(MERCURY_SPEND_MAX_LIMIT_MICROS)

export const MercurySpendSummaryParams = z.strictObject({})

/** `target` null sets the limit every profile on this host shares. `null` amount removes it. */
export const MercurySpendSetLimitParams = z.strictObject({
  target: MercuryProfileTarget.nullable(),
  period: z.enum(MERCURY_SPEND_PERIOD_VALUES),
  amountMicros: LimitMicros.nullable(),
  /** The limit you reviewed, so a raise someone else already changed isn't applied blind. */
  expectedMicros: LimitMicros.nullable()
})

/** Pausing is `mercuryProfiles.setPaused`, which also stops the owner. */
export const MercurySpendSetControlsParams = z.strictObject({
  target: MercuryProfileTarget,
  revision: z.number().int().min(0),
  unattended: z.boolean().optional(),
  turnLimitMicros: LimitMicros.nullable().optional()
})

export function mercurySpendRefusalText(reason: MercurySpendRefusal): string {
  switch (reason) {
    case 'grant-missing':
      return 'This call came from work Quirky did not admit, so it was not sent.'
    case 'grant-unknown':
    case 'grant-closed':
      return 'This call belongs to work that is no longer open, so it was not sent.'
    case 'attribution-mismatch':
      return "This call's attribution did not match the work it claimed, so it was not sent."
    case 'attempt-reused':
      return 'This call repeated an attempt that was already counted, so it was not sent.'
    case 'call-kind-invalid':
      return 'Mercury named a kind of call Quirky does not meter, so it was not sent.'
    case 'parent-missing':
      return 'A delegated call named no parent call Quirky knows, so it was not sent.'
    case 'limit-reached':
      return 'This call could exceed a spending limit you set, so it was not sent.'
    case 'parent-limit-reached':
      return 'This call could exceed the limit of the work it belongs to, so it was not sent.'
    case 'no-limit':
      return 'Unattended work needs a spending limit before it can run.'
    case 'price-unavailable':
      return "Quirky has no price for this call's model, so it was not sent."
    case 'bound-unavailable':
      return 'Quirky could not bound what this call may cost, so it was not sent.'
    case 'paused':
      return 'Spending is paused for this profile.'
    case 'ledger-unavailable':
      return "Quirky's spending record is unavailable, so no call is sent."
  }
}
