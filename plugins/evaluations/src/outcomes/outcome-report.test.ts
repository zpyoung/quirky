import { afterEach, describe, expect, it } from 'vitest'
import {
  DeliveryOutcomeFixture,
  OUTCOME_RULE,
  SYNTHETIC_DELIVERY_RECORDS,
  usd
} from '../contracts/delivery-outcome-fixture'
import { fixtureStage, unavailableCost } from '../contracts/run-history-fixture'
import type { OutcomeRule } from './outcome-rule'

const open: DeliveryOutcomeFixture[] = []
afterEach(() => {
  for (const fixture of open.splice(0)) {
    fixture.close()
  }
})
function start(rule: Partial<OutcomeRule> = {}): DeliveryOutcomeFixture {
  const fixture = new DeliveryOutcomeFixture(null, { ...OUTCOME_RULE, ...rule })
  open.push(fixture)
  return fixture
}

/** SHOP-1 takes a $3 abandoned run and a $5 one that is merged and lasts. SHOP-2 costs $2 and fails. */
async function twoIssues(rule: Partial<OutcomeRule> = {}): Promise<DeliveryOutcomeFixture> {
  const fixture = start(rule)
  fixture.commit(
    'SHOP-1',
    { runId: 'run-abandoned', status: 'stopped', cost: usd('3000000') },
    { reviews: [], stages: [fixtureStage({ checks: [] })] }
  )
  fixture.commit(
    'SHOP-1',
    { runId: 'run-kept', cost: usd('5000000'), startedAt: '2026-08-01T11:00:00.000Z' },
    { pullRequest: { provider: 'github', repo: 'shop/app', number: 1 } }
  )
  fixture.commit(
    'SHOP-2',
    { runId: 'run-failed', cost: usd('2000000') },
    { pullRequest: { provider: 'github', repo: 'shop/app', number: 2 } }
  )
  await fixture.sync()
  fixture.pullRequest(1, { state: 'merged' })
  fixture.pullRequest(2, { state: 'closed' })
  fixture.passDays(8)
  fixture.say('SHOP-1', 'follow-up-clear')
  return fixture
}
const dollars = (micros: string) => [{ currency: 'USD', micros }]

describe('cost per successful issue', () => {
  it('divides every attempt by the issues that stayed fixed, and shows experiment spend apart', async () => {
    const fixture = await twoIssues()
    expect(fixture.build().report.measures).toMatchObject({
      issues: 2,
      outcomes: { confirmed: 1, failed: 1, pending: 0, unknown: 0 },
      perSuccess: { state: 'final', amounts: dollars('10000000') },
      reliability: { attempts: 3, stopped: 1, firstAttempt: 0 }
    })

    fixture.charge({
      operationId: 'referee-1',
      issueKey: 'linear:SHOP-1',
      kind: 'referee',
      micros: '1000000'
    })
    fixture.commit(null, {
      runId: 'run-replay',
      purpose: 'replay',
      parentRunId: 'run-kept',
      cost: usd('4000000')
    })
    await fixture.sync()
    const { report } = fixture.build()
    expect(report.measures).toMatchObject({
      issues: 2,
      outcomes: { confirmed: 1, failed: 1 },
      cost: { totals: dollars('11000000') },
      perSuccess: { state: 'final', amounts: dollars('11000000') }
    })
    expect(report.experiments).toMatchObject({
      count: 1,
      cost: { totals: dollars('4000000') },
      allocated: null
    })
    expect(report.elsewhere.experiments.count).toBe(0)
  })

  it('adds experiment spend and labour only to totals of their own, and only when asked', async () => {
    const fixture = await twoIssues({
      allocateExperiments: true,
      laborRate: { currency: 'USD', microsPerHour: '60000000' }
    })
    fixture.commit(null, {
      runId: 'run-shadow',
      purpose: 'shadow',
      parentRunId: 'run-kept',
      cost: usd('4000000')
    })
    await fixture.sync()
    fixture.say('SHOP-1', 'human-minutes', '30')
    const { report } = fixture.build()
    expect(report.measures.perSuccess).toMatchObject({ amounts: dollars('10000000') })
    expect(report.experiments.allocated?.perSuccess).toMatchObject({ amounts: dollars('14000000') })
    expect(report.human).toMatchObject({
      minutes: 30,
      recorded: 1,
      missing: 1,
      withLabour: { perSuccess: { state: 'provisional', amounts: dollars('40000000') } }
    })
  })

  it('counts a repeated or late charge once, by its operation', async () => {
    const fixture = await twoIssues()
    const referee = { operationId: 'call-1', issueKey: 'linear:SHOP-1', kind: 'referee' as const }
    fixture.charge({ ...referee, micros: null })
    expect(fixture.build().report.measures.perSuccess).toMatchObject({
      state: 'provisional',
      amounts: dollars('10000000'),
      missingCharges: 1
    })
    fixture.charge({ ...referee, micros: '1000000' })
    fixture.charge({ ...referee, micros: '1000000' })
    expect(fixture.build().report.measures.perSuccess).toMatchObject({
      state: 'final',
      amounts: dollars('11000000')
    })
    expect(fixture.ledger.chargeHistory('linear:SHOP-1').map(({ micros }) => micros)).toEqual([
      null,
      '1000000'
    ])

    fixture.charge({
      ...referee,
      operationId: 'after-window',
      micros: '9000000',
      occurredAt: fixture.clock
    })
    expect(fixture.build().report).toMatchObject({
      measures: { perSuccess: { amounts: dollars('11000000') } },
      later: { cost: { totals: dollars('9000000') } }
    })

    // This one is already part of what the run cost.
    const [session] = fixtureStage().sessions
    fixture.commit(
      'SHOP-1',
      {
        runId: 'run-kept',
        cost: usd('5000000'),
        revision: 2,
        startedAt: '2026-08-01T11:00:00.000Z'
      },
      {
        pullRequest: { provider: 'github', repo: 'shop/app', number: 1 },
        stages: [fixtureStage({ sessions: session ? [{ ...session, chargeId: 'chg_kept' }] : [] })]
      }
    )
    await fixture.sync()
    fixture.charge({ ...referee, operationId: 'chg_kept', micros: '5000000' })
    expect(fixture.build().report.measures.perSuccess).toMatchObject({
      amounts: dollars('11000000')
    })
  })

  it('has no figure without a confirmed success, and keeps currencies and missing charges apart', async () => {
    const fixture = await twoIssues()
    fixture.commit('SHOP-3', { runId: 'run-unpriced', cost: unavailableCost })
    fixture.commit('SHOP-3', {
      runId: 'run-euro',
      cost: { currency: 'EUR', micros: '7000000', quality: 'reported' }
    })
    await fixture.sync()
    expect(fixture.build().report.measures).toMatchObject({
      outcomes: { confirmed: 1, failed: 1, unknown: 1 },
      perSuccess: {
        state: 'provisional',
        amounts: [{ currency: 'EUR', micros: '7000000' }, ...dollars('10000000')],
        missingCharges: 1,
        unresolved: 1
      }
    })
    fixture.say('SHOP-1', 'regression')
    // Recorded after the window, so the outcome for this window stands.
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'confirmed', laterProblem: true })
    const from = Date.parse('2026-08-01T10:30:00.000Z')
    expect(fixture.build({ to: from }).report.measures.issues).toBe(3)
    expect(fixture.build({ from }).report.measures).toMatchObject({
      issues: 0,
      cost: { totals: [], quality: 'unavailable' },
      perSuccess: { state: 'no-success' }
    })
  })

  it('counts four launches by how far they got, and only the merged one as delivered', async () => {
    const fixture = start()
    await fixture.seed(SYNTHETIC_DELIVERY_RECORDS)
    const { report } = fixture.build()
    expect(
      report.progress.map(({ stage, issues, runsWithoutWorker, cost }) => ({
        stage,
        issues,
        runsWithoutWorker,
        cost: cost.totals
      }))
    ).toEqual([
      { stage: 'not-started', issues: 1, runsWithoutWorker: 1, cost: [] },
      { stage: 'interrupted', issues: 1, runsWithoutWorker: 0, cost: dollars('1000000') },
      { stage: 'verified', issues: 1, runsWithoutWorker: 0, cost: dollars('2000000') },
      { stage: 'delivered', issues: 1, runsWithoutWorker: 0, cost: dollars('4000000') }
    ])
    expect(report.quality.delivered).toBe(1)
    expect(report.measures).toMatchObject({
      outcomes: { confirmed: 0, pending: 1, unknown: 3 },
      cost: { totals: dollars('7000000'), unpriced: 0 },
      perSuccess: { state: 'no-success' }
    })
  })
})

describe('an issue outcome', () => {
  it('waits for the window, then for someone to look, and only then counts as fixed', async () => {
    const fixture = start()
    fixture.commit('SHOP-1', { runId: 'run-1', cost: usd('1') })
    await fixture.sync()
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'unknown', reason: 'nothing-delivered' })
    fixture.pullRequest(1, { state: 'open', title: 'Save orders (SHOP-1)' })
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'pending', reason: 'review-open' })
    fixture.pullRequest(1, { state: 'merged', checksStatus: 'pending' })
    fixture.say('SHOP-1', 'follow-up-clear')
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'pending', reason: 'in-window' })
    fixture.passDays(7)
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'unknown', reason: 'checks-unknown' })
    fixture.pullRequest(1, { state: 'merged', checksStatus: 'success' })
    // The look during the window doesn't cover all of it.
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'unknown', reason: 'follow-up-missing' })
    fixture.say('SHOP-1', 'follow-up-clear', 'again')
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'confirmed', reason: 'stayed-fixed' })
  })

  it('ignores repeated and stale pull request messages, and a revert found late undoes a success', async () => {
    const fixture = start()
    fixture.commit('SHOP-1', { runId: 'run-1', cost: usd('1') })
    await fixture.sync()
    fixture.pullRequest(1, { state: 'merged', title: 'Save orders (SHOP-1)' })
    const before = fixture.ledger.observations({ retracted: true }).length
    fixture.pullRequest(1, { state: 'merged', title: 'Save orders (SHOP-1)' })
    expect(fixture.ledger.observations({ retracted: true })).toHaveLength(before)
    fixture.pullRequest(1, { state: 'open', title: 'Save orders (SHOP-1)' })
    expect(fixture.issue('SHOP-1').pullRequests).toMatchObject([{ state: 'merged' }])

    fixture.passDays(5)
    const revert = { title: 'Revert "Save orders (SHOP-1)"', headRefName: 'revert-1-SHOP-1-fix' }
    fixture.pullRequest(9, { ...revert, state: 'open' }, 'Reverts shop/app#1')
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'pending', reason: 'in-window' })
    fixture.pullRequest(9, { ...revert, state: 'merged' }, 'Reverts shop/app#1')
    fixture.pullRequest(9, { ...revert, state: 'merged' }, 'Reverts shop/app#1')
    fixture.passDays(5)
    fixture.say('SHOP-1', 'follow-up-clear')
    expect(fixture.issue('SHOP-1')).toMatchObject({
      state: 'failed',
      reason: 'reverted',
      pullRequests: [{ key: 'github:shop/app#1' }]
    })
    expect(fixture.build().report.measures.perSuccess).toEqual({ state: 'no-success' })
  })

  it('moves the outcome with a corrected attribution and keeps the history', async () => {
    const fixture = await twoIssues()
    const say = (to: string, state: 'confirmed' | 'rejected') =>
      fixture.ledger.write(() =>
        fixture.ledger.link({
          kind: 'pull-request-issue',
          from: 'github:shop/app#1',
          to,
          state,
          source: 'manual',
          evidence: null,
          by: 'owner',
          note: 'It fixed the other issue.',
          at: fixture.clock
        })
      )
    say('linear:SHOP-1', 'rejected')
    say('linear:SHOP-2', 'confirmed')
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'unknown', reason: 'nothing-delivered' })
    expect(fixture.issue('SHOP-2')).toMatchObject({ state: 'unknown', reason: 'follow-up-missing' })

    // A source that still says otherwise doesn't undo the correction.
    fixture.pullRequest(1, { state: 'merged', title: 'Save orders (SHOP-1)' })
    expect(fixture.issue('SHOP-1').pullRequests).toEqual([])
    expect(
      fixture.ledger
        .linkHistory('github:shop/app#1')
        .map(({ kind, to, state, by }) => [kind, to, state, by])
    ).toEqual([
      ['run-pull-request', 'github:shop/app#1', 'confirmed', null],
      ['pull-request-issue', 'linear:SHOP-1', 'rejected', 'owner'],
      ['pull-request-issue', 'linear:SHOP-2', 'confirmed', 'owner']
    ])
  })

  it('leaves a pull request that names several issues, or only mentions one, to a person', async () => {
    const fixture = start()
    fixture.commit('SHOP-1', { runId: 'run-1' })
    fixture.commit('SHOP-2', { runId: 'run-2' })
    await fixture.sync()
    fixture.pullRequest(1, { state: 'merged', title: 'SHOP-1 and SHOP-2' })
    fixture.pullRequest(2, { state: 'merged' }, 'Related to SHOP-2')
    expect(fixture.issue('SHOP-1').pullRequests).toEqual([])
    expect(fixture.build().attribution.unsettled.map(({ from, to }) => [from, to])).toEqual([
      ['github:shop/app#1', 'linear:SHOP-1'],
      ['github:shop/app#1', 'linear:SHOP-2'],
      ['github:shop/app#2', 'linear:SHOP-2']
    ])
  })

  it('judges a revision by what is certain, whatever it costs', async () => {
    const fixture = await twoIssues({ qualityBar: 60 })
    const bars = () =>
      fixture.build().report.byRevision.groups.map(({ issues, qualityBar }) => [issues, qualityBar])
    expect(bars()).toEqual([[2, 'missed']])
    fixture.commit('SHOP-3', { runId: 'run-3', status: 'running', finishedAt: null })
    await fixture.sync()
    expect(bars()).toEqual([[3, 'undecided']])
  })
})
