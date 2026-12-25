import type { BudgetAmount, BudgetLimits } from '../../packages/plugin-sdk/budget-reservations'
import { loopBudgetTerms } from './loop-budget-terms'
import { formatMicros } from './loop-dollars'
import type { LoopConfig } from './loop-types'

const MS_PER_MINUTE = 60_000

/** One limit made looser. `null` is no limit. */
type LoopLimitRelaxation =
  | { kind: 'limit'; dimension: keyof BudgetLimits; from: number; to: number | null }
  | { kind: 'final-reserve'; dimension: BudgetAmount; from: number; to: number }
  | { kind: 'strict'; dimension: BudgetAmount; from: true; to: false }

type LimitSettings = Pick<LoopConfig, 'adaptive' | 'agents' | 'budget' | 'caps' | 'race'>

const LIMITS = ['costMicros', 'activeMs', 'iterations', 'resets', 'concurrency'] as const
const AMOUNTS = ['costMicros', 'activeMs'] as const

/** Every limit `after` raises, removes or stops enforcing. Tightening one is not listed. */
export function loopLimitRelaxations(
  before: LimitSettings,
  after: LimitSettings
): LoopLimitRelaxation[] {
  const old = loopBudgetTerms(before)
  const next = loopBudgetTerms(after)
  const relaxed: LoopLimitRelaxation[] = []
  for (const dimension of LIMITS) {
    const from = old.limits[dimension]
    const to = next.limits[dimension]
    if (from !== undefined && (to === undefined || to > from)) {
      relaxed.push({ kind: 'limit', dimension, from, to: to ?? null })
    }
  }
  for (const dimension of AMOUNTS) {
    if (old.strict.includes(dimension) && !next.strict.includes(dimension)) {
      relaxed.push({ kind: 'strict', dimension, from: true, to: false })
    }
    const setting = dimension === 'costMicros' ? 'costUsd' : 'activeMinutes'
    // a default reserve follows the limits and checks, so only one a person set can be lowered
    const wasSet = before.budget?.finalChecks?.[setting] !== undefined
    const from = old.finalReserve[dimension] ?? 0
    const to = next.finalReserve[dimension] ?? 0
    if (wasSet && next.limits[dimension] !== undefined && to < from) {
      relaxed.push({ kind: 'final-reserve', dimension, from, to })
    }
  }
  return relaxed
}

/** Whether it moved a limit that was set. Without one, concurrency follows the workers of a race. */
export function loosensSetLimit(
  before: Pick<LimitSettings, 'budget'>,
  change: LoopLimitRelaxation
): boolean {
  return change.dimension !== 'concurrency' || before.budget?.maxConcurrency !== undefined
}

const LIMIT_NAMES: Record<keyof BudgetLimits, string> = {
  costMicros: 'cost limit',
  activeMs: 'time limit',
  iterations: 'iteration limit',
  resets: 'reset limit',
  concurrency: 'concurrency limit'
}

export function formatLoopLimit(dimension: keyof BudgetLimits, value: number): string {
  switch (dimension) {
    case 'costMicros':
      return formatMicros(value)
    case 'activeMs':
      return `${Math.round((value / MS_PER_MINUTE) * 10) / 10} minutes`
    default:
      return `${value}`
  }
}

/** One line for the budget's history. Never text from a prompt or a worker. */
export function describeLoopLimitRelaxation(change: LoopLimitRelaxation): string {
  const { dimension } = change
  const name = LIMIT_NAMES[dimension]
  if (change.kind === 'strict') {
    return `stopped requiring the ${name} while work runs`
  }
  const from = formatLoopLimit(dimension, change.from)
  if (change.kind === 'final-reserve') {
    return `lowered the ${dimension === 'costMicros' ? 'cost' : 'time'} kept for final checks from ${from} to ${formatLoopLimit(dimension, change.to)}`
  }
  return change.to === null
    ? `removed the ${name} of ${from}`
    : `raised the ${name} from ${from} to ${formatLoopLimit(dimension, change.to)}`
}
