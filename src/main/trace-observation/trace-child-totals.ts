// Weighs what a parent says a child spent in all against the requests held of that child. A total
// adds only what those requests lack, so nothing counts twice and nothing known is dropped.

import { isTrajectoryUnknown, type Known } from '../../packages/plugin-sdk/trajectory'
import {
  TRACE_PRICED_WITH_CHILD,
  type TracePrice,
  type TraceRequest,
  type TraceTokenKind
} from '../../shared/trace-cost'
import { priceOf, type UsageEvent } from './trace-request-prices'

/** One request, or one total of a child. */
export type SpendingEntry = {
  event: UsageEvent
  /** Its place in the history. */
  at: number
  /** Its attempt, which is one continuous conversation. */
  attempt: string
  purpose: TraceRequest['purpose']
  /** The child that spent it, or null. */
  child: string | null
  isFinished: boolean
  price: Known<TracePrice>
}

type Tokens = UsageEvent['tokens']

const KINDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const

/** What is held of each kind and not yet matched by a total. */
class Unmatched<Kind extends string> {
  private readonly amounts = new Map<Kind, number>()

  add(kind: Kind, amount: number): void {
    this.amounts.set(kind, (this.amounts.get(kind) ?? 0) + amount)
  }

  /** The part of `amount` that isn't held. */
  beyond(kind: Kind, amount: number): number {
    const held = this.amounts.get(kind) ?? 0
    this.amounts.set(kind, Math.max(0, held - amount))
    return Math.max(0, amount - held)
  }
}

const isCharge = (price: Known<TracePrice>): price is TracePrice =>
  !isTrajectoryUnknown(price) && price.basis.kind === 'charge'

/** What `totals` say beyond `held`, and whether their price pays for what wasn't charged in `held`. */
function restOf(
  held: readonly SpendingEntry[],
  totals: readonly SpendingEntry[]
): { rests: SpendingEntry[]; coversHeld: boolean } {
  const tokensHeld = new Unmatched<TraceTokenKind>()
  const chargesHeld = new Unmatched<string>()
  for (const { event, price } of held) {
    for (const kind of KINDS) {
      const count = event.tokens[kind]
      tokensHeld.add(kind, typeof count === 'number' ? count : 0)
    }
    if (isCharge(price)) {
      chargesHeld.add(price.currency, price.micros)
    }
  }
  const isAnyPriced = held.some(({ price }) => !isTrajectoryUnknown(price))
  const beyond = (kind: TraceTokenKind, count: Known<number>): Known<number> =>
    typeof count === 'number' ? tokensHeld.beyond(kind, count) : count
  const priceBeyond = (
    { event, price }: SpendingEntry,
    tokens: Tokens
  ): { price: Known<TracePrice>; coversHeld: boolean } => {
    if (isTrajectoryUnknown(price)) {
      return { price, coversHeld: false }
    }
    if (isCharge(price)) {
      const micros = chargesHeld.beyond(price.currency, price.micros)
      return micros > 0
        ? { price: { ...price, micros }, coversHeld: true }
        : { price: { unknown: TRACE_PRICED_WITH_CHILD }, coversHeld: false }
    }
    // An estimate of it all can't be split, so it stands only where the requests have no price.
    return isAnyPriced
      ? {
          price: priceOf({ ...event, tokens, cost: { unknown: 'not_reported' } }),
          coversHeld: false
        }
      : { price, coversHeld: true }
  }
  let coversHeld = false
  const rests = totals.flatMap((total): SpendingEntry[] => {
    const { input, output, cacheRead, cacheWrite, reasoning } = total.event.tokens
    const tokens = {
      input: beyond('input', input),
      output: beyond('output', output),
      cacheRead: beyond('cacheRead', cacheRead),
      cacheWrite: beyond('cacheWrite', cacheWrite),
      reasoning: beyond('reasoning', reasoning)
    }
    const priced = priceBeyond(total, tokens)
    coversHeld ||= priced.coversHeld
    const saysMore =
      priced.coversHeld ||
      Object.values(tokens).some((count) => typeof count === 'number' && count > 0)
    return saysMore
      ? [
          {
            ...total,
            purpose: 'child-rest',
            event: { ...total.event, tokens },
            price: priced.price
          }
        ]
      : []
  })
  return { rests, coversHeld }
}

/** A child and every child above it. Producers can contradict each other, so it ends at a repeat. */
function lineOf(child: string, parents: ReadonlyMap<string, string>): Set<string> {
  const line = new Set<string>()
  let next: string | undefined = child
  while (next !== undefined && !line.has(next)) {
    line.add(next)
    next = parents.get(next)
  }
  return line
}

/**
 * `requests` with what `totals` add to them. A child's total is read as including the children below
 * it, so the deepest come first.
 */
export function withChildTotals(
  requests: readonly SpendingEntry[],
  totals: readonly SpendingEntry[],
  parents: ReadonlyMap<string, string>
): { entries: SpendingEntry[]; childTotalsLeftOut: number } {
  const lines = new Map<string, Set<string>>()
  for (const { child } of [...requests, ...totals]) {
    if (child !== null && !lines.has(child)) {
      lines.set(child, lineOf(child, parents))
    }
  }
  const children = new Set(totals.flatMap(({ child }) => (child === null ? [] : [child])))
  const deepestFirst = [...children].sort(
    (left, right) => (lines.get(right)?.size ?? 0) - (lines.get(left)?.size ?? 0)
  )
  let entries = [...requests]
  let childTotalsLeftOut = 0
  for (const child of deepestFirst) {
    const own = totals.filter((total) => total.child === child)
    const held = new Set(
      entries.filter((entry) => entry.child !== null && lines.get(entry.child)?.has(child))
    )
    if (held.size === 0) {
      entries.push(...own)
      continue
    }
    const { rests, coversHeld } = restOf([...held], own)
    childTotalsLeftOut += own.length - rests.length
    if (coversHeld) {
      entries = entries.map((entry) =>
        held.has(entry) && !isCharge(entry.price)
          ? { ...entry, price: { unknown: TRACE_PRICED_WITH_CHILD } }
          : entry
      )
    }
    entries.push(...rests)
  }
  return { entries, childTotalsLeftOut }
}
