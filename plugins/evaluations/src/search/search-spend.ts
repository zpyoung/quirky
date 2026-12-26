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
  const ran = operations.filter(({ state }) => state !== 'released')
  const unknown = ran.filter(({ spentMicros }) => spentMicros === null)
  const knownMicros = ran.reduce<number>(
    (sum, { spentMicros }) => (spentMicros === null ? sum : sum + spentMicros),
    0
  )
  const byKind = [...new Set(ran.map(({ kind }) => kind))].sort().map((kind) => {
    const ofKind = ran.filter((entry) => entry.kind === kind)
    return {
      kind,
      knownMicros: ofKind.reduce<number>(
        (sum, { spentMicros }) => (spentMicros === null ? sum : sum + spentMicros),
        0
      ),
      unknownOperations: ofKind.filter(({ spentMicros }) => spentMicros === null).length
    }
  })
  return {
    operations,
    byKind,
    totalMicros: unknown.length === 0 ? knownMicros : null,
    knownMicros,
    unknownOperations: unknown.length,
    unmeteredOperations: ran.filter(({ isUnmetered }) => isUnmetered).length
  }
}
