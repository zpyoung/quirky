import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DeliveryOutcomeFixture, OUTCOME_RULE, usd } from '../contracts/delivery-outcome-fixture'
import { fixtureStage, type FixtureEvidence } from '../contracts/run-history-fixture'
import type { ProviderStage } from '../pipeline-run-client'
import { withoutWorkEvidence } from '../store/earlier-database.fixture'
import type { Statement } from './verification-ledger'
import { loadVerification } from './verification-reads'

const [FIRST, SECOND] = ['c'.repeat(40), 'd'.repeat(40)]
const ALL = { from: null, to: null }
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

function start(directory: string | null = null): DeliveryOutcomeFixture {
  const fixture = new DeliveryOutcomeFixture(directory, OUTCOME_RULE)
  cleanups.push(() => fixture.close())
  return fixture
}
function verify(fixture: DeliveryOutcomeFixture) {
  const { built } = loadVerification(fixture.db, fixture.project, ALL, fixture.clock)
  if (!built) {
    throw new Error('Expected a report')
  }
  return built
}
function say(fixture: DeliveryOutcomeFixture, recordKey: string, statement: Statement): void {
  fixture.verification.state({
    operationId: `${recordKey}-${JSON.stringify(statement)}`,
    recordKey,
    statement,
    by: 'owner',
    note: 'Ran it again.',
    evidence: null,
    at: fixture.clock
  })
}
const rule = (
  fixture: DeliveryOutcomeFixture,
  recordKey: string,
  verdict: 'new-defect' | 'false-alarm' | 'disputed' | 'flaky'
) => say(fixture, recordKey, { about: 'objection', ruling: { verdict } })

type Session = ProviderStage['sessions'][number]
const session = (
  sessionId: string,
  role: string,
  dollars: number,
  more: Partial<Session> = {}
) => ({
  sessionId,
  chargeId: `chg_${sessionId}`,
  memberKey: 'worktree:app',
  role,
  attempt: 1,
  round: 0,
  agent: 'claude',
  model: 'opus',
  startedAt: '2026-08-01T10:15:00.000Z',
  endedAt: '2026-08-01T10:22:00.000Z',
  outcome: 'completed',
  cost: usd(`${dollars}000000`),
  ...more
})
const review = (
  more: Partial<NonNullable<FixtureEvidence['reviews']>[number]>
): NonNullable<FixtureEvidence['reviews']>[number] => ({
  outcome: 'failed',
  commit: FIRST,
  at: '2026-08-01T10:20:00.000Z',
  attempt: 1,
  round: 0,
  ...more
})

it('keeps a dismissed, disputed or flaky objection apart from a false alarm', async () => {
  const fixture = start()
  fixture.commit(
    'SHOP-1',
    { runId: 'run-1' },
    {
      reviews: [review({ findings: ['skipped', 'argued', 'wrong'] })],
      dismissed: ['skipped'],
      checks: [
        { outcome: 'failed', commit: FIRST, at: '2026-08-01T10:23:00.000Z' },
        { outcome: 'passed', commit: FIRST, at: '2026-08-01T10:24:00.000Z' }
      ]
    }
  )
  await fixture.sync()
  rule(fixture, 'fnd_run-1_0_1', 'disputed')
  rule(fixture, 'fnd_run-1_0_2', 'false-alarm')
  const { attribution, report } = verify(fixture)
  expect(
    attribution.objections.map(({ name, state, dismissed, alsoPassed }) => [
      name,
      state,
      dismissed,
      alsoPassed
    ])
  ).toEqual([
    ['ci:tests-pass', 'unresolved', null, true],
    ['skipped', 'unresolved', 'not-repeated', false],
    ['argued', 'disputed', null, false],
    ['wrong', 'false-alarm', null, false]
  ])
  expect(report.perCatch).toMatchObject({ state: 'no-success' })
  const detectors = report.cohorts.groups[0]?.detectors
  expect(detectors?.find(({ kind }) => kind === 'review')).toMatchObject({
    precision: { count: 0, of: 1 },
    recall: { count: 0, of: 0, interval: null }
  })
})

it('doesn’t call a problem found after delivery a miss until someone shows it was there before', async () => {
  const fixture = start()
  fixture.commit(
    'SHOP-1',
    { runId: 'run-1' },
    {
      reviews: [review({ outcome: 'passed', criteria: ['orders-saved'] })],
      pullRequest: { provider: 'github', repo: 'shop/app', number: 1 }
    }
  )
  await fixture.sync()
  fixture.pullRequest(1, { state: 'merged' })
  fixture.passDays(3)
  const trouble = fixture.say('SHOP-1', 'regression')
  rule(fixture, trouble, 'new-defect')

  const reasons = () =>
    verify(fixture).attribution.defects.flatMap(({ earlier }) =>
      earlier.map(({ reason }) => reason)
    )
  expect(reasons()).toEqual(['presence-unknown'])
  expect(verify(fixture).report).toMatchObject({
    defects: { distinct: 1, caught: 0, missed: { count: 0, of: 1 }, missesUndecided: 1 },
    perCatch: { state: 'no-success' }
  })
  const [look] = verify(fixture).attribution.visits
  const { key: visit = '', input = null, detector } = look ?? {}
  const presence = { about: 'presence', visit, input } as const
  say(fixture, trouble, { ...presence, present: true })
  expect(reasons()).toEqual(['eligibility-unknown'])
  say(fixture, trouble, { about: 'eligibility', detector: detector?.key ?? '', eligible: true })
  expect(reasons()).toEqual(['missed'])
  say(fixture, trouble, { ...presence, present: false })
  expect(reasons()).toEqual(['not-present'])
})

it('says a verdict is a session’s only when no other reviewer was at work, and never calls the rest silent', async () => {
  const fixture = start()
  const open = { endedAt: null, outcome: 'running' }
  const tool = { sessionId: 'tool:trusted-local:runtime' }
  const reviewed = (sessions: Session[]) => [
    fixtureStage({ stageId: 'review', checks: [], sessions })
  ]
  fixture.commit(
    'SHOP-1',
    { runId: 'alone' },
    {
      stages: reviewed([session('one', 'check', 2, { ...open, round: null })]),
      reviews: [review({ ...tool, outcome: 'passed' })]
    }
  )
  fixture.commit(
    'SHOP-2',
    { runId: 'together' },
    {
      stages: reviewed([session('left', 'check', 2, open), session('right', 'check', 2, open)]),
      reviews: [review(tool)]
    }
  )
  fixture.commit(
    'SHOP-3',
    { runId: 'misnamed' },
    {
      stages: reviewed([session('only', 'check', 2, open)]),
      reviews: [review({ sessionId: 'unresolved:handoff_id_unknown', outcome: 'passed' })]
    }
  )
  fixture.commit(
    'SHOP-4',
    { runId: 'untimed' },
    {
      stages: reviewed([
        session('ahead', 'check', 2, { ...open, startedAt: '2026-08-01T10:21:00.000Z' })
      ]),
      reviews: [review({ sessionId: 'ahead', outcome: 'passed', elapsedMs: null })]
    }
  )
  await fixture.sync()
  const visits = (runId: string) =>
    verify(fixture)
      .attribution.visits.filter((visit) => visit.runId === runId)
      .map(({ detector, outcome, chargeIds }) => [detector.agent, outcome, chargeIds])
  expect(visits('alone')).toEqual([['claude', 'passed', ['chg_one']]])
  expect(visits('together')).toEqual([
    ['claude', 'unmatched', ['chg_left']],
    ['claude', 'unmatched', ['chg_right']],
    [null, 'failed', []]
  ])
  // It named another launch, so it isn't this session's although no other was at work.
  expect(visits('misnamed')).toEqual([
    ['claude', 'unmatched', ['chg_only']],
    [null, 'passed', []]
  ])
  // Its host's clock is ahead, so nobody knows how long it took. That isn't no time at all.
  const untimed = verify(fixture).attribution.visits.filter(({ runId }) => runId === 'untimed')
  expect(untimed).toMatchObject([{ chargeIds: ['chg_ahead'], elapsedMs: null }])
  // It rejected the work without a finding, which is still something to decide.
  expect(verify(fixture).attribution.objections).toMatchObject([
    { name: 'review:reviewer', state: 'unresolved', issues: ['linear:SHOP-2'] }
  ])
})

it('counts a review that passed a repair as a miss when the defect comes back', async () => {
  const fixture = start()
  fixture.commit(
    'SHOP-1',
    { runId: 'run-1' },
    {
      reviews: [
        review({ findings: ['lost'] }),
        review({ outcome: 'passed', commit: SECOND, at: '2026-08-01T10:40:00.000Z', round: 1 })
      ],
      checks: [{ outcome: 'failed', commit: SECOND, at: '2026-08-01T10:50:00.000Z' }]
    }
  )
  await fixture.sync()
  rule(fixture, 'fnd_run-1_0_0', 'new-defect')
  expect(verify(fixture).report.repair).toMatchObject({ verified: 1, open: 0 })
  say(fixture, 'chk_run-1_0', {
    about: 'objection',
    ruling: { verdict: 'same-defect', as: 'fnd_run-1_0_0' }
  })
  const { attribution, report } = verify(fixture)
  expect(attribution.defects[0]?.earlier).toMatchObject([
    { visit: { outcome: 'passed' }, reason: 'missed' }
  ])
  expect(report.repair).toMatchObject({ verified: 0, open: 1 })
})

it('takes neither a second opinion for a repair nor a run that can’t be split for a free one', async () => {
  const fixture = start()
  const reviews = [
    review({ commit: null, findings: ['lost'], sessionId: 'first' }),
    review({
      commit: null,
      outcome: 'passed',
      at: '2026-08-01T10:21:00.000Z',
      sessionId: 'second'
    })
  ]
  const stages = [
    fixtureStage({
      stageId: 'review',
      checks: [],
      sessions: [session('first', 'check', 1), session('second', 'check', 1)]
    })
  ]
  fixture.commit('SHOP-1', { runId: 'run-1', cost: usd('2000000') }, { stages, reviews })
  await fixture.sync()
  rule(fixture, 'fnd_run-1_0_0', 'new-defect')
  expect(verify(fixture).report).toMatchObject({
    repair: { verified: 0, open: 1, cost: null },
    perCatch: { state: 'final', amounts: [{ micros: '2000000' }] }
  })
  const unknownCost = { currency: null, micros: null, quality: 'unavailable' as const }
  fixture.commit('SHOP-1', { runId: 'run-2', cost: unknownCost }, { stages, reviews: [] })
  await fixture.sync()
  expect(verify(fixture).report.perCatch).toMatchObject({ state: 'provisional', missingCharges: 2 })
})

it('counts a charge that two reviews and two stages share once, and never a currency it can’t split', async () => {
  const fixture = start()
  const shared = session('both', 'check', 2)
  const stages = [
    fixtureStage({ checks: [], sessions: [session('build', 'work', 3)] }),
    fixtureStage({ stageId: 'review', checks: [], sessions: [shared] }),
    fixtureStage({ stageId: 'verify', checks: [], sessions: [shared] })
  ]
  const reviews = [
    review({ outcome: 'passed', sessionId: 'both' }),
    review({ outcome: 'passed', sessionId: 'both', stageId: 'verify' })
  ]
  fixture.commit('SHOP-1', { runId: 'run-1', cost: usd('6000000') }, { stages, reviews })
  await fixture.sync()
  const { report } = verify(fixture)
  const inDollars = (micros: string) => ({ totals: [{ currency: 'USD', micros }] })
  expect(report.cost).toMatchObject(inDollars('6000000'))
  expect(report.spend).toMatchObject({
    verification: inDollars('2000000'),
    building: inDollars('3000000'),
    run: inDollars('1000000')
  })
  // Both looks took the same second.
  expect(report.time).toMatchObject({ waiting: { ms: 1000, measured: 2 } })

  const euros = { ...session('build', 'work', 0), cost: { ...usd('3000000'), currency: 'EUR' } }
  fixture.commit(
    'SHOP-1',
    { runId: 'run-1', revision: 2, cost: usd('6000000') },
    { stages: [fixtureStage({ checks: [], sessions: [euros] })], reviews: [] }
  )
  await fixture.sync()
  expect(verify(fixture).report.spend).toMatchObject({
    verification: { totals: [] },
    run: inDollars('6000000')
  })
})

it('reads runs again that version 4 had read, keeps what was said, and deletes it with the project', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'verification-ledger-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const before = new DeliveryOutcomeFixture(directory, OUTCOME_RULE)
  before.commit(
    'SHOP-1',
    { runId: 'run-1' },
    {
      reviews: [
        review({ findings: ['lost'] }),
        review({ findings: ['lost'], commit: SECOND, round: 1 })
      ]
    }
  )
  await before.sync()
  withoutWorkEvidence(before.db)
  before.db.db.exec(`DROP TABLE verification_records; DROP TABLE verification_reads;
    DROP TABLE verification_statements; DROP TABLE reviewer_records; ALTER TABLE reviewer_reviews DROP COLUMN tokens_json;
    ALTER TABLE reviewer_reviews DROP COLUMN ended_at;
    DROP TABLE evaluation_documents;
    DROP TABLE evaluation_states; DROP TABLE evaluation_sends; PRAGMA user_version = 4;`)
  const after = before.restart()
  cleanups.unshift(() => after.close())
  expect(verify(after).attribution.objections).toEqual([])
  await after.sync()
  rule(after, 'fnd_run-1_0_0', 'new-defect')
  rule(after, 'fnd_run-1_0_0', 'new-defect')
  await after.sync()
  const { attribution, report } = verify(after)
  expect(attribution.objections[0]?.reports).toHaveLength(2)
  expect(report.defects).toMatchObject({ distinct: 1, detections: 1, reports: 2 })
  expect(after.verification.records().statements).toHaveLength(1)
  expect(() => after.db.db.exec(`UPDATE verification_statements SET note = ''`)).toThrow(
    'append_only'
  )

  after.observations.deleteProject(after.project)
  expect(after.verification.records()).toEqual({ records: [], reads: [], statements: [] })
})
