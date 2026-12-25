import { expect, it } from 'vitest'
import { artifact, digest, objectiveWith, PARALLEL, startSearch } from './search-scenario.fixture'
import { workerBrief } from './worker-brief'

const briefAfterOneAttempt = (changes: Parameters<typeof objectiveWith>[0]) => {
  const search = startSearch(objectiveWith(changes))
  search.run(artifact('better'), { recall: 0.9, cost: 1000 })
  const [attemptId] = search.plan()
  return { brief: workerBrief(search.inputs.objective, search.state, attemptId), search }
}

it('gives a worker the same brief when validation or holdout cases change', () => {
  const { brief } = briefAfterOneAttempt({})
  const resealed = briefAfterOneAttempt({
    dataset: { id: 'dataset', revision: 2, digest: digest('7') }
  })
  expect(resealed.brief).toEqual(brief)
  expect(brief?.metrics.map(({ id, parentValue }) => [id, parentValue])).toEqual([
    ['recall', 0.9],
    ['cost', 1000]
  ])
})

it('names no evidence, dataset, evaluator or cost of the search', () => {
  const { brief, search } = briefAfterOneAttempt({})
  const text = JSON.stringify(brief)
  const { objective } = search.inputs
  const sealed = [
    'report-',
    objective.dataset.digest,
    objective.developmentDigest,
    objective.scoring.digest,
    search.state.objectiveDigest,
    ...Object.values(objective.protectedInputs),
    'session-',
    'budget'
  ]
  expect(sealed.filter((entry) => text.includes(entry))).toEqual([])
})

it("tells a lane why its own attempts failed, and nothing about another lane's", () => {
  const search = startSearch(objectiveWith(), PARALLEL)
  const [first, second] = search.plan()
  search.dispatch(first)
  search.draft(first, artifact('cheat', { scoring: 'secret-rule' }))
  search.dispatch(second)
  search.draft(second, artifact('weak'))
  search.startScoring(second)
  search.score(second, { recall: 0.5, cost: 1000 })
  const [laneOne, laneTwo] = search.plan()
  const outcomes = (attemptId: string) =>
    workerBrief(search.inputs.objective, search.state, attemptId)?.earlierOutcomes
  expect(outcomes(laneOne)).toEqual([{ code: 'protected_path_changed', subject: null }])
  expect(outcomes(laneTwo)).toEqual([{ code: 'limit_failed', subject: 'recall' }])
})
