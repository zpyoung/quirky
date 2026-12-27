import { describe, expect, it } from 'vitest'
import {
  applyBudget,
  draftOperationId,
  finishOperation,
  openSearchBudget,
  releaseUnsent,
  reserveDraft,
  scoreOperation,
  scoreOperationId,
  type BudgetStep
} from './search-budget'
import type { SearchPolicy } from './search-policy'
import { objectiveWith } from './search-scenario.fixture'
import {
  combinedSearchSpend,
  finalOneTimeTotal,
  finalOperationSpends,
  finalSearchSpendTotal,
  searchSpend
} from './search-spend'
import type { SearchAttempt } from './search-state'

const digest = 'a'.repeat(64)
const policy: SearchPolicy = {
  workers: 1,
  lineage: 'independent',
  justification: null,
  models: ['model-1'],
  seed: 'seed-1',
  stretchTargets: [],
  leaseMs: 60_000,
  draftBound: { costMicros: 1_000, activeMs: 60_000 },
  scoreBound: { costMicros: 500, activeMs: 30_000 },
  bounds: 'enforced',
  hardLimits: []
}
const attempt = (attemptId: string): SearchAttempt => ({
  attemptId,
  laneId: 'lane-1',
  laneOrdinal: 0,
  parentAttemptId: null,
  parentDigest: digest,
  model: 'model-1',
  seed: 'seed-1',
  stretchTarget: null,
  state: 'reserved',
  draftTry: 0,
  scoreTry: 0,
  worker: null,
  scratchId: null,
  leaseExpiresAt: null,
  draftDigest: null,
  candidate: null,
  changes: [],
  score: null,
  standing: null,
  isLate: false,
  reasons: []
})

const unwrap = (step: BudgetStep) => {
  if (!step.ok) {
    throw new Error(step.refusal)
  }
  return step.budget
}

describe('search spend', () => {
  it('splits drafting from scoring and links each charge to its attempt', () => {
    const opened = unwrap(openSearchBudget('search-1', objectiveWith(), policy))
    const first = attempt('attempt-1')
    let budget = unwrap(reserveDraft(opened, policy, first, 'search-1', 0))
    budget = unwrap(
      applyBudget(budget, [{ type: 'dispatch', opId: draftOperationId(first), now: 1 }])
    )
    budget = unwrap(
      finishOperation(budget, draftOperationId(first), {
        costMicros: 80,
        quality: 'reported',
        activeMs: 1_000,
        isFinal: true
      })
    )
    budget = unwrap(
      applyBudget(budget, [
        { type: 'reserve', operation: scoreOperation(policy, first), now: 2 },
        { type: 'dispatch', opId: scoreOperationId(first), now: 3 }
      ])
    )
    budget = unwrap(
      finishOperation(budget, scoreOperationId(first), {
        costMicros: 40,
        quality: 'reported',
        activeMs: 500,
        isFinal: true
      })
    )

    const spend = searchSpend({ budget })
    expect(spend.byKind).toEqual([
      { kind: 'draft', knownMicros: 80, unknownOperations: 0 },
      { kind: 'scoring', knownMicros: 40, unknownOperations: 0 }
    ])
    expect(spend.totalMicros).toBe(120)
    expect(spend.unknownOperations).toBe(0)
    expect(spend.operations.map(({ operationId, attemptId }) => [operationId, attemptId])).toEqual([
      [draftOperationId(first), 'attempt-1'],
      [scoreOperationId(first), 'attempt-1']
    ])
    expect(spend.operations.every(({ isFinal }) => isFinal)).toBe(true)
  })

  it('keeps a partly known kind at its known amount, with the rest unknown', () => {
    const freePolicy: SearchPolicy = {
      ...policy,
      draftBound: { costMicros: 0, activeMs: 60_000 }
    }
    const opened = unwrap(openSearchBudget('search-1', objectiveWith(), policy))
    const known = attempt('attempt-1')
    let budget = unwrap(reserveDraft(opened, policy, known, 'search-1', 0))
    budget = unwrap(
      applyBudget(budget, [{ type: 'dispatch', opId: draftOperationId(known), now: 1 }])
    )
    budget = unwrap(
      finishOperation(budget, draftOperationId(known), {
        costMicros: 80,
        quality: 'reported',
        activeMs: 1_000,
        isFinal: true
      })
    )
    const imported = attempt('attempt-2')
    budget = unwrap(reserveDraft(budget, freePolicy, imported, 'search-1', 2))
    budget = unwrap(
      applyBudget(budget, [{ type: 'dispatch', opId: draftOperationId(imported), now: 3 }])
    )
    budget = unwrap(
      finishOperation(budget, draftOperationId(imported), {
        costMicros: null,
        quality: 'unavailable',
        activeMs: 1_000,
        isFinal: false
      })
    )

    const spend = searchSpend({ budget })
    expect(spend.byKind).toEqual([{ kind: 'draft', knownMicros: 80, unknownOperations: 1 }])
    expect(spend.knownMicros).toBe(80)
    expect(spend.totalMicros).toBeNull()
    expect(spend.unknownOperations).toBe(1)
    expect(spend.unmeteredOperations).toBe(1)
  })

  it('never counts unmetered or unsent work as free', () => {
    const freePolicy: SearchPolicy = {
      ...policy,
      draftBound: { costMicros: 0, activeMs: 60_000 }
    }
    const opened = unwrap(openSearchBudget('search-1', objectiveWith(), freePolicy))
    const imported = attempt('attempt-1')
    let budget = unwrap(reserveDraft(opened, freePolicy, imported, 'search-1', 0))
    budget = unwrap(
      applyBudget(budget, [{ type: 'dispatch', opId: draftOperationId(imported), now: 1 }])
    )
    budget = unwrap(
      finishOperation(budget, draftOperationId(imported), {
        costMicros: null,
        quality: 'unavailable',
        activeMs: 1_000,
        isFinal: false
      })
    )
    const unsent = attempt('attempt-2')
    budget = unwrap(reserveDraft(budget, freePolicy, unsent, 'search-1', 2))
    budget = releaseUnsent(budget, 'attempt-2')

    const spend = searchSpend({ budget })
    expect(spend.totalMicros).toBeNull()
    expect(spend.knownMicros).toBe(0)
    expect(spend.unknownOperations).toBe(1)
    expect(spend.unmeteredOperations).toBe(1)
    expect(spend.byKind).toEqual([{ kind: 'draft', knownMicros: 0, unknownOperations: 1 }])
    expect(
      spend.operations.map(({ operationId, state, spentMicros }) => [
        operationId,
        state,
        spentMicros
      ])
    ).toContainEqual([draftOperationId(unsent), 'released', null])
  })

  const spentBudget = (searchId: string, attemptId: string, micros: number, isFinal = true) => {
    const opened = unwrap(openSearchBudget(searchId, objectiveWith(), policy))
    const item = attempt(attemptId)
    let budget = unwrap(reserveDraft(opened, policy, item, searchId, 0))
    budget = unwrap(
      applyBudget(budget, [{ type: 'dispatch', opId: draftOperationId(item), now: 1 }])
    )
    return unwrap(
      finishOperation(budget, draftOperationId(item), {
        costMicros: micros,
        quality: 'reported',
        activeMs: 1_000,
        isFinal
      })
    )
  }

  it('sums distinct searches at equal totals and counts a repeated receipt once', () => {
    const first = spentBudget('search-1', 'attempt-1', 40)
    const second = spentBudget('search-2', 'attempt-1', 40)
    expect(
      combinedSearchSpend([
        { searchId: 'search-1', budget: first },
        { searchId: 'search-2', budget: second }
      ]).totalMicros
    ).toBe(80)
    expect(
      combinedSearchSpend([
        { searchId: 'search-1', budget: first },
        { searchId: 'search-1', budget: first }
      ]).totalMicros
    ).toBe(40)
  })

  it('lets a final correction replace an earlier reading, and leaves conflicting finals unknown', () => {
    const early = spentBudget('search-1', 'attempt-1', 10, false)
    const corrected = spentBudget('search-1', 'attempt-1', 40)
    expect(
      combinedSearchSpend([
        { searchId: 'search-1', budget: early },
        { searchId: 'search-1', budget: corrected }
      ]).totalMicros
    ).toBe(40)
    const conflicting = spentBudget('search-1', 'attempt-1', 50)
    expect(
      combinedSearchSpend([
        { searchId: 'search-1', budget: corrected },
        { searchId: 'search-1', budget: conflicting }
      ]).totalMicros
    ).toBeNull()
  })

  it('keeps contradictory finals unknown in every duplicate order', () => {
    const forty = { searchId: 'search-1', budget: spentBudget('search-1', 'attempt-1', 40) }
    const fifty = { searchId: 'search-1', budget: spentBudget('search-1', 'attempt-1', 50) }
    const orders = [
      [forty, fifty, fifty],
      [fifty, forty, fifty],
      [fifty, fifty, forty],
      [forty, forty, fifty],
      [forty, fifty, forty],
      [fifty, forty, forty]
    ]
    for (const order of orders) {
      expect(combinedSearchSpend(order).totalMicros).toBeNull()
      expect(finalSearchSpendTotal(order)).toBeNull()
    }
  })

  it('reports interim spend generally but leaves the payback total unknown until final', () => {
    const interim = spentBudget('search-1', 'attempt-1', 10, false)
    expect(combinedSearchSpend([{ searchId: 'search-1', budget: interim }]).totalMicros).toBe(10)
    expect(finalSearchSpendTotal([{ searchId: 'search-1', budget: interim }])).toBeNull()
    const corrected = spentBudget('search-1', 'attempt-1', 40)
    expect(
      finalSearchSpendTotal([
        { searchId: 'search-1', budget: interim },
        { searchId: 'search-1', budget: corrected }
      ])
    ).toBe(40)
    const opened = unwrap(openSearchBudget('search-1', objectiveWith(), policy))
    const item = attempt('attempt-1')
    let reserved = unwrap(reserveDraft(opened, policy, item, 'search-1', 0))
    reserved = unwrap(
      applyBudget(reserved, [{ type: 'dispatch', opId: draftOperationId(item), now: 1 }])
    )
    expect(finalSearchSpendTotal([{ searchId: 'search-1', budget: reserved }])).toBeNull()
    const unsent = attempt('attempt-2')
    let released = unwrap(reserveDraft(opened, policy, unsent, 'search-1', 0))
    released = releaseUnsent(released, unsent.attemptId)
    expect(finalSearchSpendTotal([{ searchId: 'search-1', budget: released }])).toBe(0)
  })

  it('joins search and qualification charges, counting a shared receipt once', () => {
    const search35 = [{ searchId: 'search-1', budget: spentBudget('search-1', 'attempt-1', 35) }]
    const trial5 = spentBudget('search-9', 'attempt-2', 5)
    expect(finalOneTimeTotal(search35, trial5)).toBe(40)
    const search40 = [{ searchId: 'search-1', budget: spentBudget('search-1', 'attempt-1', 40) }]
    expect(finalOneTimeTotal(search40, trial5)).toBe(45)
    const shared5 = spentBudget('search-1', 'attempt-1', 5)
    expect(finalOneTimeTotal([{ searchId: 'search-1', budget: shared5 }], shared5)).toBe(5)
    const shared7 = spentBudget('search-1', 'attempt-1', 7)
    expect(finalOneTimeTotal([{ searchId: 'search-1', budget: shared5 }], shared7)).toBeNull()
    expect(finalOperationSpends(trial5)?.map(({ spentMicros }) => spentMicros)).toEqual([5])
    expect(finalOperationSpends(spentBudget('search-9', 'attempt-2', 5, false))).toBeNull()
  })

  it('stays exact at the safe integer edge with a shared cost, and unknown past it', () => {
    const big = Number.MAX_SAFE_INTEGER
    const spentMany = (entries: readonly { attemptId: string; micros: number }[]) => {
      const objective = objectiveWith({
        limits: { costMicros: big, activeMs: 100_000, attempts: 20, deadlineAt: 1_000_000 }
      })
      const wide: SearchPolicy = {
        ...policy,
        draftBound: { costMicros: big, activeMs: 60_000 }
      }
      let budget = unwrap(openSearchBudget('search-1', objective, wide))
      for (const entry of entries) {
        const item = attempt(entry.attemptId)
        const bounded: SearchPolicy = {
          ...wide,
          draftBound: { costMicros: entry.micros, activeMs: 60_000 }
        }
        budget = unwrap(reserveDraft(budget, bounded, item, 'search-1', 0))
        budget = unwrap(
          applyBudget(budget, [{ type: 'dispatch', opId: draftOperationId(item), now: 1 }])
        )
        budget = unwrap(
          finishOperation(budget, draftOperationId(item), {
            costMicros: entry.micros,
            quality: 'reported',
            activeMs: 1_000,
            isFinal: true
          })
        )
      }
      return budget
    }
    const search = spentMany([
      { attemptId: 'attempt-1', micros: 5 },
      { attemptId: 'attempt-2', micros: big - 1005 }
    ])
    const trial = spentMany([
      { attemptId: 'attempt-1', micros: 5 },
      { attemptId: 'attempt-3', micros: 1000 }
    ])
    expect(finalOneTimeTotal([{ searchId: 'search-1', budget: search }], trial)).toBe(big)
    const over = spentMany([
      { attemptId: 'attempt-1', micros: 5 },
      { attemptId: 'attempt-3', micros: 1010 }
    ])
    expect(finalOneTimeTotal([{ searchId: 'search-1', budget: search }], over)).toBeNull()
  })
})
