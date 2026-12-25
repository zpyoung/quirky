import { expect, it } from 'vitest'
import { configurationDigest } from '../evidence/evidence-records'
import { searchProvenance } from './shortlist'
import {
  artifact,
  BASELINE_DIGEST,
  candidateFor,
  objectiveWith,
  scoreFor,
  startSearch,
  usage,
  type Result
} from './search-scenario.fixture'

const finish = (results: Result[], shortlistLimit = 3) => {
  const search = startSearch(objectiveWith({ shortlistLimit }))
  const ids = results.map((result, index) => search.run(artifact(`draft ${index}`), result))
  search.stop()
  const reasons = search.freeze()
  const names = search.state.shortlist?.candidates.map(({ id }) =>
    ids.findIndex((attemptId) => id === `draft-${attemptId}`)
  )
  return { search, ids, reasons, names }
}

it('ends empty and keeps the baseline when every candidate loses', () => {
  const { search, reasons } = finish([
    { recall: 0.82, cost: 1000 },
    { recall: 0.85, cost: 1500 },
    { recall: 0.95, cost: 500, constraint: 'failed' },
    { recall: 0.95, cost: 500, constraint: 'unknown' }
  ])
  expect(reasons).toEqual(['no_eligible_candidate'])
  expect(search.state).toMatchObject({ phase: 'empty', shortlist: null, bestAttemptId: null })
  expect(search.inputs.objective.baseline).toEqual(objectiveWith().baseline)
})

it('puts the best first, keeps trade-offs and drops what another candidate beats', () => {
  const results = [
    { recall: 0.9, cost: 500 },
    { recall: 0.98, cost: 1900 },
    { recall: 0.89, cost: 900 },
    { recall: 0.85, cost: 300 }
  ]
  expect(finish(results).names).toEqual([1, 0, 3])
  expect(finish(results, 1).names).toEqual([1])
})

it('may shortlist an unsupported gain without calling it the best', () => {
  const { search, ids, names } = finish([{ recall: 0.88, cost: 1000, spread: 0.05 }])
  expect(names).toEqual([0])
  expect(search.state.bestAttemptId).toBeNull()
  expect(search.state.attempts[ids[0]].reasons).toContainEqual({
    code: 'no_supported_gain',
    subject: 'recall',
    evidenceIds: [`report-${ids[0]}`]
  })
})

it.each<[string, Result]>([
  ['too few units', { recall: 0.95, cost: 500, samples: 9 }],
  ['an unknown cost', { recall: 0.95, cost: null }],
  ['a floor its uncertainty may miss', { recall: 0.82, cost: 500, spread: 0.05 }]
])('calls %s inconclusive', (_name, result) => {
  const { search, ids, names } = finish([result])
  expect(names).toBeUndefined()
  expect(search.state.attempts[ids[0]].standing).toBe('rejected')
  expect(search.state.attempts[ids[0]].reasons[0].code).toBe('inconclusive')
})

it('records every attempt with its parent, change, cost and reason', () => {
  const search = startSearch()
  const first = search.run(artifact('better'), { recall: 0.9, cost: 1000 })
  const second = search.run(artifact('forbidden', { scoring: 'x' }), { recall: 1, cost: 1 })
  const [third] = search.plan()
  search.dispatch(third)
  search.send({
    type: 'end-attempt',
    attemptId: third,
    ending: 'failed',
    usage: usage(null),
    now: 8
  })
  search.stop(9)
  search.freeze()
  const { attempts, totals } = searchProvenance(search.inputs.objective, search.state)
  const winner = search.state.attempts[first].candidate
  const winnerDigest = winner && configurationDigest(winner.configuration)
  expect(attempts).toMatchObject([
    {
      attemptId: first,
      parentAttemptId: null,
      parentDigest: BASELINE_DIGEST,
      changes: [{ path: '/stages/id=review/prompt' }],
      usage: { costMicros: 120, quality: 'reported' }
    },
    {
      attemptId: second,
      parentAttemptId: first,
      parentDigest: winnerDigest,
      reasons: [{ code: 'protected_path_changed', subject: '/scoring' }],
      usage: { costMicros: 80, quality: 'reported' }
    },
    { attemptId: third, usage: { costMicros: null, quality: 'unavailable' } }
  ])
  expect(totals).toMatchObject({
    costMicros: null,
    quality: 'partial',
    heldMicros: 100,
    elapsedMs: 9,
    viableDigests: [winnerDigest]
  })
})

it('supports nothing with a value whose uncertainty nobody recorded', () => {
  const search = startSearch(objectiveWith({ targetValue: 0.95 }))
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  search.draft(attemptId, artifact('better'))
  search.startScoring(attemptId)
  const digest = configurationDigest(candidateFor(artifact('better')).configuration)
  const score = scoreFor(attemptId, digest, { recall: 0.99, cost: 900 })
  score.result.measurements.recall.uncertainty = null
  search.send({ type: 'record-score', attemptId, score, usage: usage(40), now: 4 })
  expect(search.state.bestAttemptId).toBeNull()
  expect(search.try({ type: 'check-stop', now: 5 })).toEqual([])
  expect(search.state.attempts[attemptId].reasons.map(({ code }) => code)).toEqual([
    'inconclusive',
    'limit_unknown'
  ])
})
