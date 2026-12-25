import { afterEach, beforeEach, expect, it } from 'vitest'
import { DeliveryOutcomeFixture, usd } from '../contracts/delivery-outcome-fixture'
import { fixtureStage, unavailableCost } from '../contracts/run-history-fixture'
import { StoredLoops } from '../loops/loop-store'
import { observeProject } from './observation-source'
import type { RunObservation } from './run-observation'

let fixture: DeliveryOutcomeFixture
beforeEach(() => {
  fixture = new DeliveryOutcomeFixture()
})
afterEach(() => fixture.close())

function observe() {
  const snapshot = observeProject(fixture.db, fixture.project, fixture.clock)
  if (snapshot === null) {
    throw new Error('no_rule')
  }
  return snapshot
}
const presenceOf = ({ signals }: RunObservation, pattern: string) =>
  signals.find((signal) => signal.pattern.id === pattern)?.presence
/** Nothing in these is missing from the records, so the runs count as read. */
const wholeStages = () => [fixtureStage({ checks: [] })]

it('observes work without a pull request, such as in a folder, that a person marked as delivered', async () => {
  fixture.commit(
    'SHOP-1',
    { runId: 'run-folder', scopeId: 'folder:/work/shop', cost: usd('3000000') },
    { reviews: [], stages: wholeStages() }
  )
  await fixture.sync()
  const deliveredAt = fixture.clock
  fixture.say('SHOP-1', 'delivered', 'accepted')
  fixture.say('SHOP-1', 'checks', 'success')
  const [open] = observe().observations
  expect(open).toMatchObject({ runId: 'run-folder', outcome: { status: 'pending' } })
  expect(presenceOf(open, 'no-independent-review')).toBe('present')

  fixture.passDays(1)
  fixture.say('SHOP-1', 'regression')
  expect(observe().observations).toMatchObject([
    {
      attempt: 1,
      outcome: { status: 'failed', observedAt: fixture.clock },
      cost: { micros: 3_000_000, quality: 'reported' },
      durationMs: 1_800_000,
      familyId: null,
      signals: expect.arrayContaining([
        expect.objectContaining({ presence: 'present', actionableAt: deliveredAt })
      ])
    }
  ])
})

it('keeps what nobody knows as unknown, and leaves experiments out', async () => {
  const price = { quality: 'reported' as const }
  fixture.commit('SHOP-1', { runId: 'run-unpriced', cost: unavailableCost })
  fixture.commit('SHOP-2', {
    runId: 'run-euro',
    cost: { ...price, currency: 'EUR', micros: '5' },
    // Its clock was set back while it ran.
    finishedAt: '2026-08-01T09:00:00.000Z'
  })
  fixture.commit(
    'SHOP-3',
    { runId: 'run-working', status: 'running', finishedAt: null, cost: usd('9') },
    { stages: [fixtureStage()] }
  )
  fixture.commit('SHOP-3', { runId: 'run-replay', purpose: 'replay', parentRunId: 'run-working' })
  await fixture.sync()

  const { observations } = observe()
  const byRun = new Map(observations.map((entry) => [entry.runId, entry]))
  expect([...byRun.keys()].toSorted()).toEqual(['run-euro', 'run-unpriced', 'run-working'])
  const unknown = { cost: { micros: null, quality: 'unavailable' }, humanMs: null }
  expect(byRun.get('run-unpriced')).toMatchObject(unknown)
  expect(byRun.get('run-euro')).toMatchObject({ ...unknown, durationMs: null })
  expect(byRun.get('run-working')).toMatchObject({
    endedAt: null,
    durationMs: null,
    coverage: 'partial',
    cost: { micros: 9, quality: 'partial' }
  })
})

it('takes a second run as another attempt, and two issues that share a run as one task', async () => {
  const later = '2026-08-01T11:00:00.000Z'
  fixture.commit('SHOP-1', { runId: 'run-1', status: 'stopped' })
  fixture.commit('SHOP-1', { runId: 'run-2', startedAt: later, finishedAt: later })
  await fixture.sync()
  fixture.commit('SHOP-2', { runId: 'run-3', startedAt: later, finishedAt: later })
  await fixture.sync()
  const link = (to: string) =>
    fixture.ledger.write(() =>
      fixture.ledger.link({
        kind: 'run-issue',
        from: 'run-2',
        to,
        state: 'confirmed',
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: null,
        at: fixture.clock
      })
    )
  expect(new Set(observe().observations.map(({ taskId }) => taskId)).size).toBe(2)

  link('linear:SHOP-2')
  const { observations } = observe()
  expect(new Set(observations.map(({ taskId }) => taskId)).size).toBe(1)
  expect(observations.map(({ runId, attempt }) => [runId, attempt])).toEqual([
    ['run-1', 1],
    ['run-2', 2],
    ['run-3', 3]
  ])
  expect(observations.map((entry) => presenceOf(entry, 'restarted-work'))).toEqual([
    'absent',
    'present',
    'present'
  ])
})

it('doesn’t say that nobody decided anything when a decision has no readable date', async () => {
  const decision = { id: 'd', kind: 'question', state: 'settled', by: 'owner', round: 1 }
  const decided = (at: string) => ({
    stages: [fixtureStage({ checks: [], decisions: [{ ...decision, at, optionId: null }] })]
  })
  fixture.commit('SHOP-1', { runId: 'run-dated' }, decided('2026-08-01T10:05:00.000Z'))
  fixture.commit('SHOP-2', { runId: 'run-undated' }, decided('soon'))
  await fixture.sync()
  const found = observe().observations.map((entry) => [
    entry.runId,
    presenceOf(entry, 'person-stepped-in')
  ])
  expect(Object.fromEntries(found)).toEqual({ 'run-dated': 'present', 'run-undated': 'unknown' })
})

it('says that the list of runs may be incomplete when Pipelines wasn’t read lately', async () => {
  fixture.commit('SHOP-1', { runId: 'run-1' })
  await fixture.sync()
  const sourcesAt = () => observe().sources.map(({ coverage }) => coverage)
  expect(sourcesAt()).toEqual(['complete', 'complete'])
  fixture.passDays(1)
  expect(sourcesAt()).toEqual(['partial', 'complete'])
})

it('dates a failure by the reopening that only the tracker showed, or by when the work was given up', async () => {
  fixture.commit('SHOP-1', { runId: 'run-reopened' })
  fixture.commit('SHOP-2', { runId: 'run-abandoned' })
  await fixture.sync()
  fixture.say('SHOP-1', 'delivered', 'accepted')
  fixture.say('SHOP-1', 'issue-status', 'done')
  fixture.passDays(2)
  const failedAt = fixture.clock
  fixture.say('SHOP-1', 'issue-status', 'todo')
  fixture.say('SHOP-2', 'abandoned')
  fixture.passDays(1)
  const { observations } = observe()
  expect(observations.map(({ runId, outcome }) => [runId, outcome]).toSorted()).toEqual([
    ['run-abandoned', { status: 'failed', observedAt: failedAt }],
    ['run-reopened', { status: 'failed', observedAt: failedAt }]
  ])

  const link = { issueKey: 'linear:SHOP-2', by: 'owner', at: fixture.clock, note: 'It tried.' }
  new StoredLoops(fixture.db, fixture.project).link('loop-1', link)
  const shared = observe().observations.find(({ runId }) => runId === 'run-abandoned')
  expect(shared?.outcome).toEqual({ status: 'unknown', observedAt: null })
})

it('counts the same reviews as the outcome does: none from before the attempt that was delivered', async () => {
  const pullRequest = { provider: 'github' as const, repo: 'shop/app', number: 1 }
  const later = { startedAt: '2026-08-01T11:00:00.000Z', finishedAt: '2026-08-01T11:30:00.000Z' }
  const stages = wholeStages()
  fixture.commit('SHOP-1', { runId: 'run-reviewed', status: 'stopped' }, { stages })
  fixture.commit('SHOP-1', { runId: 'run-merged', ...later }, { pullRequest, stages, reviews: [] })
  await fixture.sync()
  fixture.pullRequest(1, { state: 'merged' })
  expect(fixture.issue('SHOP-1').review).toBe('unknown')
  expect(observe().observations.map((entry) => presenceOf(entry, 'no-independent-review'))).toEqual(
    ['absent', 'present']
  )
})

it('still counts the review of the first delivery after another part was delivered', async () => {
  const pullRequest = (number: number) => ({
    stages: wholeStages(),
    pullRequest: { provider: 'github' as const, repo: 'shop/app', number }
  })
  fixture.commit('SHOP-1', { runId: 'run-first' }, pullRequest(1))
  await fixture.sync()
  fixture.pullRequest(1, { state: 'merged' })
  fixture.passDays(1)
  const at = new Date(fixture.clock).toISOString()
  const second = { runId: 'run-second', startedAt: at, finishedAt: at }
  fixture.commit('SHOP-1', second, { ...pullRequest(2), reviews: [] })
  await fixture.sync()
  fixture.pullRequest(2, { state: 'merged' })
  expect(observe().observations.map((entry) => presenceOf(entry, 'no-independent-review'))).toEqual(
    ['absent', 'absent']
  )
})
