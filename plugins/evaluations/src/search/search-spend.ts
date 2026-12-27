import type { BudgetRecord } from '@quirky/plugin-sdk/budget-reservations'
import type { SearchState } from './search-state'

/** Drafting is the worker's charge, scoring the independent check's. Other kinds keep their name. */
export type SpendKind = 'draft' | 'scoring' | string

export type OperationSpend = {
  operationId: string
  attemptId: string
  kind: SpendKind
  state: string
  /** Null is unknown, never free. An unmetered operation that ran has no reading at all. */
  spentMicros: number | null
  isFinal: boolean
  isUnmetered: boolean
}

export type SpendSummary = {
  operations: OperationSpend[]
  byKind: { kind: SpendKind; knownMicros: number; unknownOperations: number }[]
  /** The sum of every known amount. Null while any operation that ran has none. */
  totalMicros: number | null
  knownMicros: number
  unknownOperations: number
  unmeteredOperations: number
}

const kindOf = ({ kind }: BudgetRecord['request']): SpendKind =>
  kind === 'worker' ? 'draft' : kind === 'evaluator' ? 'scoring' : kind

function spendOf(record: BudgetRecord): OperationSpend {
  const { request, state, readings, assumed } = record
  const reading = readings[request.opId]
  const spentMicros = reading?.costMicros ?? assumed?.costMicros ?? null
  return {
    operationId: request.opId,
    attemptId: request.allowanceId,
    kind: kindOf(request),
    state,
    spentMicros,
    isFinal: reading?.final ?? false,
    isUnmetered: !request.metered && request.bound.costMicros === null
  }
}

/**
 * Actual spend of a search, split by drafting and scoring, with every operation linked to its
 * attempt. Work nobody metered — an imported draft, a folder closed without a result — stays
 * unknown instead of counting as nothing.
 */
export function searchSpend({ budget }: Pick<SearchState, 'budget'>): SpendSummary {
  const operations = Object.values(budget.operations)
    .map(spendOf)
    .sort((left, right) => left.operationId.localeCompare(right.operationId))
  return summarizeOperations(operations)
}
function summarizeOperations(operations: OperationSpend[]): SpendSummary {
  const ran = operations.filter(({ state }) => state !== 'released')
  const unknown = ran.filter(({ spentMicros }) => spentMicros === null)
  let knownMicros = 0
  let overflow = false
  for (const { spentMicros } of ran) {
    if (spentMicros !== null) {
      knownMicros += spentMicros
      overflow ||= !Number.isSafeInteger(knownMicros)
    }
  }
  const byKind = [...new Set(ran.map(({ kind }) => kind))].sort().map((kind) => {
    const ofKind = ran.filter((entry) => entry.kind === kind)
    return {
      kind,
      knownMicros: ofKind.reduce(
        (sum, { spentMicros }) => (spentMicros === null ? sum : sum + spentMicros),
        0
      ),
      unknownOperations: ofKind.filter(({ spentMicros }) => spentMicros === null).length
    }
  })
  return {
    operations,
    byKind,
    totalMicros: unknown.length === 0 && !overflow ? knownMicros : null,
    knownMicros,
    unknownOperations: unknown.length,
    unmeteredOperations: ran.filter(({ isUnmetered }) => isUnmetered).length
  }
}

const rankOf = (op: OperationSpend): number => (op.spentMicros === null ? 0 : op.isFinal ? 2 : 1)

function mergeOperation(left: OperationSpend, right: OperationSpend): OperationSpend {
  if (left.spentMicros === right.spentMicros) {
    return left.isFinal ? left : right
  }
  if (rankOf(left) !== rankOf(right)) {
    return rankOf(left) > rankOf(right) ? left : right
  }
  return { ...left, spentMicros: null, isFinal: false }
}

/**
 * Spend of several searches joined by receipt identity: the search and its operation. The
 * same receipt delivered twice counts once, a final reading replaces an earlier one, and
 * two different finals for one receipt leave the total unknown. Distinct searches never
 * fold together, even at equal totals, because their operations are distinct receipts.
 */
export function combinedSearchSpend(
  searches: readonly { searchId: string; budget: SearchState['budget'] }[]
): SpendSummary {
  const merged = new Map<string, OperationSpend>()
  const conflicted = new Set<string>()
  for (const search of searches) {
    for (const op of searchSpend(search).operations) {
      const key = `${search.searchId}\0${op.operationId}`
      if (conflicted.has(key)) {
        continue
      }
      const current = merged.get(key)
      if (!current) {
        merged.set(key, op)
        continue
      }
      if (rankOf(current) === rankOf(op) && current.spentMicros !== op.spentMicros) {
        if (current.isFinal) {
          conflicted.add(key)
        }
        merged.set(key, { ...current, spentMicros: null, isFinal: false })
        continue
      }
      merged.set(key, mergeOperation(current, op))
    }
  }
  const operations = [...merged.values()].sort((left, right) =>
    left.operationId.localeCompare(right.operationId)
  )
  return summarizeOperations(operations)
}

/**
 * The one-time total a payback may subtract: every operation that ran has a final
 * reading (released operations never ran). Interim, assumed or conflicting charges
 * leave it unknown, however complete the general summary above looks.
 */
export function finalSearchSpendTotal(
  searches: readonly { searchId: string; budget: SearchState['budget'] }[]
): number | null {
  const combined = combinedSearchSpend(searches)
  const ran = combined.operations.filter(({ state }) => state !== 'released')
  return combined.totalMicros !== null && ran.every(({ isFinal }) => isFinal)
    ? combined.totalMicros
    : null
}

/**
 * The final charge of every operation that ran in one budget, or null while any ran
 * operation is interim, assumed or unsafe to add. Released operations never ran and
 * carry no amount; a budget with no check operation simply has no check charges here,
 * which is not the same as a check whose cost is unknown.
 */
export function finalOperationSpends(budget: SearchState['budget']): OperationSpend[] | null {
  const summary = searchSpend({ budget })
  const ran = summary.operations.filter(({ state }) => state !== 'released')
  if (summary.totalMicros === null || !ran.every(({ isFinal }) => isFinal)) {
    return null
  }
  return ran.every(({ spentMicros }) => spentMicros !== null && Number.isSafeInteger(spentMicros))
    ? ran
    : null
}

/**
 * One-time development spend joined across ledgers: search receipts plus the linked
 * plan's own trial and qualification operations. A charge recorded under the same
 * operation identity in both is counted once at its agreed final amount; disagreement
 * or ambiguity leaves the total unknown rather than guessed.
 */
export function finalOneTimeTotal(
  searches: readonly { searchId: string; budget: SearchState['budget'] }[],
  trialBudget: SearchState['budget']
): number | null {
  const combined = combinedSearchSpend(searches)
  const ran = combined.operations.filter(({ state }) => state !== 'released')
  if (combined.totalMicros === null || !ran.every(({ isFinal }) => isFinal)) {
    return null
  }
  const trial = finalOperationSpends(trialBudget)
  if (trial === null) {
    return null
  }
  let trialTotal = 0
  for (const { spentMicros } of trial) {
    trialTotal += spentMicros ?? 0
    if (!Number.isSafeInteger(trialTotal)) {
      return null
    }
  }
  let overlap = 0
  for (const op of trial) {
    const matches = ran.filter(({ operationId }) => operationId === op.operationId)
    if (matches.length > 1) {
      return null
    }
    if (matches.length === 1) {
      if (matches[0].spentMicros !== op.spentMicros) {
        return null
      }
      overlap += op.spentMicros ?? 0
      if (!Number.isSafeInteger(overlap)) {
        return null
      }
    }
  }
  const total = combined.totalMicros + trialTotal - overlap
  return Number.isSafeInteger(total) ? total : null
}
