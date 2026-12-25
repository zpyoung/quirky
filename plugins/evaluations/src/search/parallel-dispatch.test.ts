import { expect, it } from 'vitest'
import { planDispatch } from './parallel-dispatch'
import { artifact, objectiveWith, PARALLEL, POLICY, startSearch } from './search-scenario.fixture'

const parents = (search: ReturnType<typeof startSearch>) =>
  planDispatch(search.inputs.objective, search.state, 5).map(({ laneId, parentAttemptId }) => [
    laneId,
    parentAttemptId
  ])

const improveFirstLane = (lineage: 'independent' | 'share-verified') => {
  const search = startSearch(objectiveWith(), { ...PARALLEL, lineage })
  const [first, second] = search.plan()
  for (const [id, recall] of [
    [first, 0.95],
    [second, 0.9]
  ] as const) {
    search.dispatch(id)
    search.draft(id, artifact(id))
    search.startScoring(id)
    search.score(id, { recall, cost: 1000 })
  }
  return { search, first, second }
}

it('keeps lineages apart unless verified results are shared', () => {
  const apart = improveFirstLane('independent')
  expect(parents(apart.search)).toEqual([
    ['lane-1', apart.first],
    ['lane-2', apart.second]
  ])
  const shared = improveFirstLane('share-verified')
  expect(parents(shared.search)).toEqual([
    ['lane-1', shared.first],
    ['lane-2', shared.first]
  ])
})

it('shares only what was scored, and leaves a running attempt as it was', () => {
  const search = startSearch(objectiveWith(), { ...PARALLEL, lineage: 'share-verified' })
  const [first, second] = search.plan()
  search.dispatch(first)
  search.dispatch(second)
  const pinned = { ...search.state.attempts[second] }
  search.draft(first, artifact('better'))
  expect(parents(search)).toEqual([])
  search.startScoring(first)
  search.score(first, { recall: 0.95, cost: 1000 })
  expect(search.state.attempts[second]).toEqual(pinned)
  expect(parents(search)).toEqual([['lane-1', first]])
})

it('admits one of two requests for the last reservation', () => {
  const limits = { ...objectiveWith().limits, costMicros: 250 }
  const search = startSearch(objectiveWith({ limits }), PARALLEL)
  const planned = planDispatch(search.inputs.objective, search.state, 1)
  expect(planned.map((attempt) => search.try({ type: 'plan-attempt', attempt, now: 1 }))).toEqual([
    [],
    ['refused:budget_refused:final-check-reserve']
  ])
  const { state } = search
  expect(search.try({ type: 'plan-attempt', attempt: planned[0], now: 2 })).toEqual([])
  expect(search.state).toBe(state)
})

it('hands out stretch targets past the development result, which decide nothing', () => {
  const stretchTargets = [0.8, 0.9, 0.99]
  const search = startSearch(objectiveWith(), { ...PARALLEL, stretchTargets })
  const [first, second] = search.plan()
  const targets = [first, second].map((id) => search.state.attempts[id].stretchTarget)
  expect(targets).toEqual([0.9, 0.99])
  search.dispatch(second)
  search.draft(second, artifact('short of its stretch target'))
  search.startScoring(second)
  search.score(second, { recall: 0.92, cost: 1000 })
  expect(search.state.attempts[second].standing).toBe('best')
})

it('repeats the same plans from the same seed', () => {
  const plan = (seed: string) => startSearch(objectiveWith(), { ...POLICY, seed })
  const first = (search: ReturnType<typeof startSearch>) =>
    planDispatch(search.inputs.objective, search.state, 1)
  expect(first(plan('a'))).toEqual(first(plan('a')))
  expect(first(plan('a'))[0].seed).not.toBe(first(plan('b'))[0].seed)
})
