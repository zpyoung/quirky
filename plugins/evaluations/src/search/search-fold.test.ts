import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { expect, it } from 'vitest'
import type { JsonValue } from '../evidence/canonical-digest'
import { configurationDigest } from '../evidence/evidence-records'
import { isShortlisted } from '../evidence/search-objective'
import { planDispatch } from './parallel-dispatch'
import { openSearch } from './search-fold'
import { outstandingWork } from './search-stopping'
import { searchStateSchema, type SearchState } from './search-state'
import {
  artifact,
  BASELINE,
  BASELINE_SCORE,
  candidateFor,
  digest,
  inputsFor,
  objectiveWith,
  PARALLEL,
  POLICY,
  PROTECTED,
  scoreFor,
  startSearch,
  usage
} from './search-scenario.fixture'

const spend = (state: SearchState) => {
  const summary = summarizeBudget(state.budget, state.searchId)
  return [summary?.spentMicros, summary?.heldMicros]
}
const shortlisted = (state: SearchState, prompt: string): boolean =>
  state.shortlist !== null &&
  isShortlisted(state.shortlist, configurationDigest(candidateFor(artifact(prompt)).configuration))

it('lets only the better candidate through to independent comparison', () => {
  const search = startSearch()
  const better = search.run(artifact('better'), { recall: 0.95, cost: 1100 })
  const cheap = search.run(artifact('cheap'), { recall: 0.7, cost: 100 })
  const cheat = search.run(artifact('cheat', { scoring: 'always-pass' }), { recall: 1, cost: 1 })
  search.stop()
  search.freeze()
  expect(search.state.phase).toBe('frozen')
  expect(search.state.shortlist?.candidates.map(({ id }) => id)).toEqual([`draft-${better}`])
  expect(search.state.attempts[cheap]).toMatchObject({
    standing: 'rejected',
    reasons: [{ code: 'limit_failed', subject: 'recall', evidenceIds: [`report-${cheap}`] }]
  })
  expect(search.state.attempts[cheat]).toMatchObject({ state: 'discarded', score: null })
})

it('scores a duplicate only once and keeps what it cost', () => {
  const search = startSearch()
  search.run(artifact('better'), { recall: 0.95, cost: 1100 })
  const [again] = search.plan()
  search.dispatch(again)
  expect(search.draft(again, artifact('better'))).toEqual(['duplicate_candidate'])
  expect(search.state.attempts[again].state).toBe('discarded')
  expect(spend(search.state)).toEqual([80 + 40 + 80, 0])
})

it('neither scores nor charges again after a restart', () => {
  const search = startSearch()
  const attemptId = search.run(artifact('better'), { recall: 0.95, cost: 1100 })
  search.state = searchStateSchema.parse(JSON.parse(JSON.stringify(search.state)))
  search.send({ type: 'recover', now: 5 })
  const before = search.state
  expect(search.score(attemptId, { recall: 0.95, cost: 1100 })).toEqual([])
  expect(search.state).toBe(before)
  expect(search.score(attemptId, { recall: 0.99, cost: 1 })).toEqual(['refused:score_conflict'])
  search.send({
    type: 'record-usage',
    operationId: `${attemptId}:score:0`,
    usage: usage(40),
    now: 6
  })
  expect(spend(search.state)).toEqual([120, 0])
  expect(search.state.bestAttemptId).toBe(attemptId)
})

it('ignores a score that only the worker reported', () => {
  const search = startSearch()
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  search.draft(attemptId, artifact('better'))
  search.startScoring(attemptId)
  const content = candidateFor(artifact('better'))
  const score = scoreFor(attemptId, configurationDigest(content.configuration), {
    recall: 1,
    cost: 1
  })
  const claim = {
    ...score,
    evidence: [{ ...score.evidence[0], origin: 'worker-claim' as const }]
  }
  const event = { type: 'record-score', attemptId, usage: usage(1), now: 4 } as const
  expect(search.try({ ...event, score: claim })).toEqual(['refused:evidence_not_independent'])
  expect(
    search.try({
      ...event,
      score: { ...score, evaluator: { kind: 'agent', id: `session-${attemptId}` } }
    })
  ).toEqual(['refused:evaluator_is_worker'])
  expect(search.try({ ...event, score: { ...score, nature: 'simulated' } })).toContain(
    'refused:nature_differs_from_baseline'
  )
  expect(search.state.bestAttemptId).toBeNull()
})

it('keeps money for the check when drafting has used up the rest', () => {
  const limits = { ...objectiveWith().limits, costMicros: 270 }
  const search = startSearch(objectiveWith({ limits }))
  search.run(artifact('better'), { recall: 0.95, cost: 1100 })
  const [last] = search.plan()
  search.dispatch(last)
  expect(search.draft(last, artifact('worse'), 100)).toEqual([])
  search.startScoring(last)
  search.score(last, { recall: 0.86, cost: 1200 }, 50)
  expect(spend(search.state)).toEqual([270, 0])
  expect(search.try({ type: 'check-stop', now: 5 })).toEqual(['budget_exhausted'])
  search.freeze()
  expect(shortlisted(search.state, 'better')).toBe(true)
})

it('counts unknown spend at its bound, and charges a late bill once', () => {
  const limits = { ...objectiveWith().limits, costMicros: 290 }
  const search = startSearch(objectiveWith({ limits }))
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  search.draft(attemptId, artifact('better'), null)
  search.startScoring(attemptId)
  search.score(attemptId, { recall: 0.95, cost: 1100 })
  expect(spend(search.state)).toEqual([40, 100])
  const bill = {
    type: 'record-usage',
    operationId: `${attemptId}:draft:0`,
    usage: usage(70),
    now: 6
  } as const
  search.send(bill)
  search.send(bill)
  expect(spend(search.state)).toEqual([110, 0])
})

it('gives back a reservation that a crash kept from being sent', () => {
  const search = startSearch()
  const [attemptId] = search.plan()
  search.send({ type: 'recover', now: 2 })
  expect(search.state.attempts[attemptId]).toMatchObject({ state: 'reserved', draftTry: 1 })
  expect(spend(search.state)).toEqual([null, 100])
  search.dispatch(attemptId)
  const worker = { kind: 'agent', id: 'another-session' } as const
  expect(
    search.try({ type: 'dispatch-draft', attemptId, worker, scratchId: 'scratch-2', now: 3 })
  ).toEqual(['refused:draft_already_sent'])
})

it('sends an unsent check again after a crash, but never one that may be running', () => {
  const search = startSearch()
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  search.draft(attemptId, artifact('better'))
  search.send({ type: 'reserve-score', attemptId, now: 3 })
  search.send({ type: 'recover', now: 4 })
  expect(search.state.attempts[attemptId].state).toBe('drafted')
  search.startScoring(attemptId)
  search.send({ type: 'recover', now: 5 })
  expect(search.state.attempts[attemptId].state).toBe('uncertain')
  expect(search.try({ type: 'reserve-score', attemptId, now: 6 })).toEqual([
    'refused:score_not_expected'
  ])
  expect(outstandingWork(search.state)).toEqual([
    { attemptId, operationId: `${attemptId}:score:1`, action: 'reconcile' }
  ])
  expect(search.score(attemptId, { recall: 0.95, cost: 1100 })).toEqual([])
  expect(search.state.attempts[attemptId]).toMatchObject({ standing: 'best', isLate: true })
})

it('settles a race between two improvements the same way in either order', () => {
  const finish = (isReversed: boolean, spread: number) => {
    const search = startSearch(objectiveWith(), PARALLEL)
    const ids = search.plan()
    const results = [
      { recall: 0.92, cost: 500, spread },
      { recall: 0.97, cost: 1500, spread }
    ]
    ids.forEach((id, index) => {
      search.dispatch(id)
      search.draft(id, artifact(`draft ${index}`))
      search.startScoring(id)
    })
    for (const index of isReversed ? [1, 0] : [0, 1]) {
      search.score(ids[index], results[index])
    }
    const { attempts, bestAttemptId } = search.state
    return {
      best: ids.indexOf(bestAttemptId ?? ''),
      standings: ids.map((id) => attempts[id].standing)
    }
  }
  const clear = { best: 1, standings: ['alternative', 'best'] }
  expect([finish(false, 0), finish(true, 0)]).toEqual([clear, clear])
  const overlapping = { best: 0, standings: ['best', 'alternative'] }
  expect([finish(false, 0.04), finish(true, 0.04)]).toEqual([overlapping, overlapping])
})

it('frees the slot of an expired worker, holds its money and files its result as late', () => {
  const search = startSearch()
  const [lost] = search.plan()
  search.dispatch(lost, 1)
  expect(search.try({ type: 'expire-lease', attemptId: lost, now: 1000 })).toEqual([
    'refused:lease_not_expired'
  ])
  search.send({ type: 'expire-lease', attemptId: lost, now: 1001 })
  expect(spend(search.state)).toEqual([null, 100])
  const [next] = search.plan(1002)
  search.dispatch(next, 1002)
  expect(search.draft(lost, artifact('late'), 90, 1003)).toEqual([])
  expect(search.try({ type: 'reserve-score', attemptId: lost, now: 1003 })).toEqual([
    'refused:late_draft_waits'
  ])
  search.draft(next, artifact('better'), 80, 1004)
  search.startScoring(next, 1005)
  search.score(next, { recall: 0.95, cost: 1100 })
  search.startScoring(lost, 1006)
  search.score(lost, { recall: 0.9, cost: 900 })
  expect(search.state.attempts[lost]).toMatchObject({ standing: 'alternative', isLate: true })
})

it('never lets a late result change a frozen shortlist, but still charges for it', () => {
  const search = startSearch(objectiveWith(), PARALLEL)
  const [first, second] = search.plan()
  for (const id of [first, second]) {
    search.dispatch(id)
    search.draft(id, artifact(id))
    search.startScoring(id)
  }
  search.score(first, { recall: 0.9, cost: 1000 })
  search.stop()
  expect(search.state.phase).toBe('stopping')
  expect(search.freeze()).toEqual(['refused:search_not_stopped'])
  search.send({ type: 'expire-lease', attemptId: second, now: 2000 })
  search.freeze()
  const { shortlist } = search.state
  expect(search.score(second, { recall: 1, cost: 1 })).toEqual(['result_after_freeze'])
  expect(search.state.shortlist).toBe(shortlist)
  expect(search.state.bestAttemptId).toBe(first)
  expect(spend(search.state)).toEqual([80 + 80 + 40 + 40, 0])
  expect(planDispatch(search.inputs.objective, search.state, 3)).toEqual([])
})

it('cancels owned work, starts nothing new and waits for what was sent', () => {
  const search = startSearch(objectiveWith(), PARALLEL)
  const [sent, unsent] = search.plan()
  search.dispatch(sent)
  search.stop()
  expect(search.state.attempts[unsent].state).toBe('cancelled')
  expect(outstandingWork(search.state)).toEqual([
    { attemptId: sent, operationId: `${sent}:draft:0`, action: 'cancel' }
  ])
  search.send({
    type: 'end-attempt',
    attemptId: sent,
    ending: 'cancelled',
    usage: usage(30),
    now: 12
  })
  expect(search.state).toMatchObject({ phase: 'stopped', stoppedAt: 12 })
  expect(spend(search.state)).toEqual([30, 0])
})

it('gives every worker its own session and scratch space', () => {
  const search = startSearch(objectiveWith(), PARALLEL)
  const [first, second] = search.plan()
  search.dispatch(first)
  const event = { type: 'dispatch-draft', attemptId: second, now: 1 } as const
  const worker = { kind: 'agent', id: 'fresh' } as const
  const { worker: used } = search.state.attempts[first]
  expect(search.try({ ...event, worker: used ?? worker, scratchId: 'fresh' })).toEqual([
    'refused:worker_session_reused'
  ])
  expect(search.try({ ...event, worker, scratchId: `scratch-${first}` })).toEqual([
    'refused:scratch_space_reused'
  ])
})

it('funds hints and referees from the same allowance and only for a running draft', () => {
  const support = { concurrency: 1, callsPerAttempt: 2, bound: { costMicros: 20, activeMs: 100 } }
  const search = startSearch(objectiveWith(), { ...POLICY, support })
  const [attemptId] = search.plan()
  const call = (callId: string) =>
    ({ type: 'reserve-support', attemptId, callId, kind: 'referee', now: 1 }) as const
  expect(search.try(call('one'))).toEqual(['refused:support_not_expected'])
  search.dispatch(attemptId)
  search.send(call('one'))
  expect(search.try(call('two'))).toEqual(['refused:budget_refused:concurrency-limit'])
  search.send({ type: 'dispatch-support', attemptId, callId: 'one', now: 1 })
  search.send({ type: 'end-support', attemptId, callId: 'one', usage: usage(null, null), now: 2 })
  expect(spend(search.state)).toEqual([null, 100 + 20])
  search.send(call('two'))
  expect(search.try(call('three'))).toEqual(['refused:budget_refused:concurrency-limit'])
  search.send({ type: 'end-support', attemptId, callId: 'two', usage: null, now: 2 })
  expect(spend(search.state)).toEqual([null, 100 + 20])
})

it('refuses to go on with an objective that changed', () => {
  const search = startSearch()
  const relaxed = { ...search.inputs, objective: objectiveWith({ minimumUnits: 1 }) }
  const driver = Object.assign(startSearch(), { inputs: relaxed, state: search.state })
  expect(driver.try({ type: 'check-stop', now: 1 })).toEqual(['refused:objective_changed'])
})

it('refuses an attempt whose plan another result has overtaken', () => {
  const search = startSearch(objectiveWith(), { ...PARALLEL, lineage: 'share-verified' })
  const [first, second] = search.plan()
  search.dispatch(second)
  search.send({
    type: 'end-attempt',
    attemptId: second,
    ending: 'failed',
    usage: usage(10),
    now: 2
  })
  const [stale] = planDispatch(search.inputs.objective, search.state, 2)
  search.dispatch(first)
  search.draft(first, artifact('better'))
  search.startScoring(first)
  search.score(first, { recall: 0.95, cost: 1100 })
  expect(search.try({ type: 'plan-attempt', attempt: stale, now: 5 })).toEqual([
    'refused:plan_outdated'
  ])
})

it('opens only a search that can be measured, checked and paid for', () => {
  const codes = (
    changes: Parameters<typeof objectiveWith>[0],
    policy: object = {},
    baselineScore: object = BASELINE_SCORE
  ) => {
    const opened = openSearch(inputsFor(objectiveWith(changes)), {
      searchId: 'search-1',
      policy: { ...POLICY, ...policy },
      baselineScore,
      now: 0
    })
    return opened.ok ? [] : [...new Set(opened.reasons.map(({ code }) => code))]
  }
  const { limits } = objectiveWith()
  expect(codes({})).toEqual([])
  expect(codes({ targetMetricId: 'speed' })).toEqual(['target_metric_unknown'])
  expect(codes({ limits: { ...limits, costMicros: 149 } })).toEqual(['budget_below_one_attempt'])
  expect(codes({}, { bounds: 'estimate' })).toEqual(['hard_limit_needs_enforced_bounds'])
  expect(codes({}, { workers: 2 })).toEqual(['parallel_needs_justification'])
  expect(codes({}, { stretchTargets: [1.5] })).toEqual(['stretch_target_out_of_range'])
  const [recall] = objectiveWith().metrics
  expect(codes({ metrics: [recall, { ...recall, id: 'speed' }] })).toEqual([
    'baseline_inconclusive'
  ])
  expect(codes({ developmentDigest: digest('0') })).toEqual(['development_cases_mismatch'])
})

it('keeps a refused draft from reaching the evaluator', () => {
  const search = startSearch()
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  search.send({
    type: 'record-draft',
    attemptId,
    draft: candidateFor(artifact('better')),
    artifact: artifact('better'),
    protectedInputs: { ...PROTECTED, evaluator: digest('0') },
    usage: usage(80),
    now: 2
  })
  expect(search.try({ type: 'reserve-score', attemptId, now: 3 })).toEqual([
    'refused:score_not_expected'
  ])
})

it('charges a bill for work it thought was never sent, with its time', () => {
  const search = startSearch()
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  const event = { type: 'end-attempt', attemptId, usage: usage(null), now: 2 } as const
  search.send({ ...event, ending: 'not-sent' })
  const operationId = `${attemptId}:draft:0`
  search.send({ type: 'record-usage', operationId, usage: usage(70, 30), now: 3 })
  expect(spend(search.state)).toEqual([70, 0])
  expect(summarizeBudget(search.state.budget, 'search-1')?.activeMs).toMatchObject({
    spent: 30,
    held: 0
  })
  const unknown = { type: 'record-usage', operationId: 'none', usage: usage(null), now: 3 } as const
  expect(search.try(unknown)).toEqual(['refused:budget_refused:operation-unknown'])
})

it('starts no support call for a worker whose lease expired', () => {
  const support = { concurrency: 2, callsPerAttempt: 2, bound: { costMicros: 20, activeMs: 100 } }
  const search = startSearch(objectiveWith(), { ...POLICY, support })
  const [attemptId] = search.plan()
  search.dispatch(attemptId, 1)
  for (const callId of ['sent', 'unsent']) {
    search.send({ type: 'reserve-support', attemptId, callId, kind: 'hint', now: 1 })
  }
  search.send({ type: 'dispatch-support', attemptId, callId: 'sent', now: 1 })
  search.send({ type: 'expire-lease', attemptId, now: 1001 })
  expect(search.try({ type: 'dispatch-support', attemptId, callId: 'unsent', now: 1002 })).toEqual([
    'refused:support_not_expected'
  ])
  expect(spend(search.state)).toEqual([null, 100 + 20])
  search.stop(1003)
  expect(search.state.phase).toBe('stopped')
})

it('never lets an evaluator become a worker, because it has seen the labels', () => {
  const search = startSearch()
  const [attemptId] = search.plan()
  const { evaluator } = BASELINE_SCORE
  expect(
    search.try({
      type: 'dispatch-draft',
      attemptId,
      worker: evaluator,
      scratchId: 'fresh',
      now: 1
    })
  ).toEqual(['refused:worker_is_evaluator'])
})

it.each<[string, () => JsonValue, string]>([
  ['a number JSON cannot keep', () => JSON.parse('{"stages":1e999}'), 'draft_unreadable'],
  [
    'nesting without end',
    () => JSON.parse('['.repeat(9999) + ']'.repeat(9999)),
    'draft_unreadable'
  ],
  ['a huge path', () => ({ ...BASELINE, ['k'.repeat(2000)]: 1 }), 'draft_change_too_large']
])('discards a draft with %s, keeps its cost and can still be loaded', (_name, content, code) => {
  const search = startSearch()
  const [attemptId] = search.plan()
  search.dispatch(attemptId)
  const event = {
    type: 'record-draft',
    attemptId,
    draft: candidateFor(artifact('better')),
    artifact: content(),
    protectedInputs: PROTECTED,
    usage: usage(80),
    now: 2
  } as const
  expect(search.try(event)).toEqual([code])
  expect(search.try(event)).toEqual([])
  expect(spend(search.state)).toEqual([80, 0])
  expect(searchStateSchema.parse(JSON.parse(JSON.stringify(search.state)))).toEqual(search.state)
})

it('refuses a clock or an ID that the stored state could not hold', () => {
  const search = startSearch()
  expect(search.try({ type: 'check-stop', now: Number.NaN })).toEqual(['refused:event_malformed'])
  search.stop()
  expect(search.try({ type: 'freeze', shortlistId: 'not a token', now: 11 })).toEqual([
    'refused:event_malformed'
  ])
  const opening = { policy: POLICY, baselineScore: BASELINE_SCORE, now: 0 }
  expect(openSearch(inputsFor(objectiveWith()), { ...opening, searchId: 'not a token' }).ok).toBe(
    false
  )
})
