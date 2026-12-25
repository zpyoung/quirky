import { expect, it } from 'vitest'
import { objectiveWith, artifact, PARALLEL, startSearch, usage } from './search-scenario.fixture'

const check = (search: ReturnType<typeof startSearch>, now = 5) =>
  search.try({ type: 'check-stop', now })

it('stops at the target only when the whole range supports it', () => {
  const search = startSearch(objectiveWith({ targetValue: 0.95 }))
  search.run(artifact('unsure'), { recall: 0.97, cost: 1000, spread: 0.03 })
  expect(check(search)).toEqual([])
  search.run(artifact('sure'), { recall: 0.995, cost: 1000, spread: 0.005 })
  expect(check(search)).toEqual(['target_reached'])
})

it('does not stop for a target that only an ineligible candidate reaches', () => {
  const search = startSearch(objectiveWith({ targetValue: 0.95 }))
  search.run(artifact('unsafe'), { recall: 1, cost: 1000, constraint: 'failed' })
  expect(check(search)).toEqual([])
})

it('stops when attempts no longer improve on the best', () => {
  const search = startSearch(objectiveWith({ stopAfterAttemptsWithoutProgress: 2 }))
  search.run(artifact('worse'), { recall: 0.81, cost: 1000 })
  search.run(artifact('better'), { recall: 0.9, cost: 1000 })
  search.run(artifact('better'), { recall: 0.9, cost: 1000 })
  expect(check(search)).toEqual([])
  search.run(artifact('same'), { recall: 0.905, cost: 1000 })
  expect(check(search)).toEqual(['no_progress'])
  expect(search.state.phase).toBe('stopped')
  expect(search.plan()).toEqual([])
})

it('counts an attempt that was never sent as unused', () => {
  const limits = { ...objectiveWith().limits, attempts: 1 }
  const search = startSearch(objectiveWith({ limits }))
  const [unsent] = search.plan()
  search.dispatch(unsent)
  const event = { type: 'end-attempt', attemptId: unsent, usage: usage(null), now: 2 } as const
  search.send({ ...event, ending: 'not-sent' })
  expect(check(search)).toEqual([])
  search.run(artifact('better'), { recall: 0.9, cost: 1000 })
  expect(check(search)).toEqual(['attempts_used'])
})

it('drops an unchecked draft at the deadline and keeps what was already scored', () => {
  const search = startSearch()
  const best = search.run(artifact('better'), { recall: 0.9, cost: 1000 })
  const [open] = search.plan()
  search.dispatch(open)
  search.draft(open, artifact('unchecked'))
  expect(check(search, 1_000_000)).toEqual(['deadline_passed'])
  expect(search.state.attempts[open].state).toBe('discarded')
  search.freeze(1_000_001)
  expect(search.state.shortlist?.candidates.map(({ id }) => id)).toEqual([`draft-${best}`])
})

it('does not call the budget used up while running work may give some back', () => {
  const limits = { ...objectiveWith().limits, costMicros: 320 }
  const search = startSearch(objectiveWith({ limits }), PARALLEL)
  const [first, second] = search.plan()
  search.dispatch(first)
  search.dispatch(second)
  search.send({
    type: 'end-attempt',
    attemptId: first,
    ending: 'failed',
    usage: usage(100),
    now: 2
  })
  expect(check(search)).toEqual([])
  search.send({
    type: 'end-attempt',
    attemptId: second,
    ending: 'failed',
    usage: usage(100),
    now: 3
  })
  expect(check(search)).toEqual(['budget_exhausted'])
})

it('ends a stopped search at the deadline when a draft was never checked', () => {
  const search = startSearch(objectiveWith({ targetValue: 0.95 }), PARALLEL)
  const [first, second] = search.plan()
  for (const id of [first, second]) {
    search.dispatch(id)
    search.draft(id, artifact(id))
  }
  search.startScoring(first)
  search.score(first, { recall: 0.99, cost: 900 })
  expect(check(search)).toEqual(['target_reached'])
  expect(search.state.phase).toBe('stopping')
  expect(check(search, 1_000_000)).toEqual(['deadline_passed'])
  expect(search.state.phase).toBe('stopped')
})

it('gives up when workers can never be started', () => {
  const limits = { ...objectiveWith().limits, attempts: 2 }
  const search = startSearch(objectiveWith({ limits }))
  for (let launch = 0; launch < 3; launch += 1) {
    const [attemptId] = search.plan()
    search.dispatch(attemptId)
    search.send({ type: 'end-attempt', attemptId, ending: 'not-sent', usage: usage(null), now: 2 })
  }
  expect(search.plan()).toEqual([])
  expect(check(search)).toEqual(['attempts_not_sent'])
})
