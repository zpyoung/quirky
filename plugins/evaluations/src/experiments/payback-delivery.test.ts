import { afterEach, describe, expect, it } from 'vitest'
import { DeliveryOutcomeFixture, OUTCOME_RULE, usd } from '../contracts/delivery-outcome-fixture'
import { unavailableCost } from '../contracts/run-history-fixture'
import { StoredLoops } from '../loops/loop-store'
import {
  deliveryArmOf,
  deliveryJoinOf,
  deliverySnapshotOf,
  revisionKey,
  type DeliverySnapshot
} from './payback-delivery'

const open: DeliveryOutcomeFixture[] = []
afterEach(() => {
  for (const fixture of open.splice(0)) {
    fixture.close()
  }
})
const start = (): DeliveryOutcomeFixture => {
  const fixture = new DeliveryOutcomeFixture()
  open.push(fixture)
  return fixture
}

const BASELINE = { kind: 'snapshot' as const, id: 'feature', revision: 1, digest: 'a'.repeat(64) }
const CANDIDATE = { kind: 'snapshot' as const, id: 'feature', revision: 2, digest: 'b'.repeat(64) }
const COHORT = { taskClass: 'review', risk: 'low' }

async function delivered(
  fixture: DeliveryOutcomeFixture,
  issue: string,
  runId: string,
  cost: {
    currency: string | null
    micros: string | null
    quality: 'reported' | 'estimated' | 'partial' | 'unavailable'
  },
  definition: typeof BASELINE | typeof CANDIDATE,
  number: number
) {
  fixture.commit(
    issue,
    { runId, cost, definition },
    { pullRequest: { provider: 'github', repo: 'shop/app', number } }
  )
  await fixture.sync()
  fixture.pullRequest(number, { state: 'merged' })
  fixture.passDays(8)
  fixture.say(issue, 'follow-up-clear')
  fixture.say(issue, 'task-class', COHORT.taskClass)
  fixture.say(issue, 'risk', COHORT.risk)
}

const snapshotOf = (fixture: DeliveryOutcomeFixture): DeliverySnapshot =>
  deliverySnapshotOf(
    fixture.ledger.records(),
    fixture.observations.runs(fixture.project),
    OUTCOME_RULE,
    fixture.clock,
    new StoredLoops(fixture.db, fixture.project).loopsByIssue()
  )

const armOf = (
  fixture: DeliveryOutcomeFixture,
  definition: typeof BASELINE | typeof CANDIDATE,
  cohort: { taskClass: string | null; risk: string | null } = COHORT
) => deliveryArmOf(snapshotOf(fixture), revisionKey(definition), cohort, 'USD')

describe('delivery join', () => {
  it('joins both revisions in the cohort at $3.20 and $2.40 per confirmed issue', async () => {
    const fixture = start()
    await delivered(fixture, 'SHOP-1', 'run-base', usd('3200000'), BASELINE, 1)
    await delivered(fixture, 'SHOP-2', 'run-cand', usd('2400000'), CANDIDATE, 2)
    expect(armOf(fixture, BASELINE)).toMatchObject({
      state: 'complete',
      perSuccessMicros: 3_200_000,
      successes: 1,
      issues: 1,
      unresolved: 0,
      excludedIssues: 0
    })
    expect(armOf(fixture, CANDIDATE)).toMatchObject({
      state: 'complete',
      perSuccessMicros: 2_400_000,
      currency: 'USD'
    })
    const join = deliveryJoinOf(snapshotOf(fixture), {
      projectKey: fixture.project,
      cohortProjectKey: fixture.project,
      ...COHORT,
      baselineKey: revisionKey(BASELINE),
      candidateKey: revisionKey(CANDIDATE),
      currency: 'USD'
    })
    expect(join.windowDays).toBe(7)
    expect(join.baseline.state).toBe('complete')
    expect(join.candidate.state).toBe('complete')
    const otherProject = deliveryJoinOf(snapshotOf(fixture), {
      projectKey: 'project:elsewhere',
      cohortProjectKey: fixture.project,
      ...COHORT,
      baselineKey: revisionKey(BASELINE),
      candidateKey: revisionKey(CANDIDATE),
      currency: 'USD'
    })
    expect(otherProject.baseline.state).toBe('absent')
    expect(otherProject.candidate.state).toBe('absent')
    expect(armOf(fixture, BASELINE, { taskClass: 'feature', risk: 'low' }).state).toBe('absent')
  })

  it('credits neither side when both revisions share one definition key', async () => {
    const fixture = start()
    await delivered(fixture, 'SHOP-1', 'run-base', usd('3200000'), BASELINE, 1)
    const join = deliveryJoinOf(snapshotOf(fixture), {
      projectKey: fixture.project,
      cohortProjectKey: fixture.project,
      ...COHORT,
      baselineKey: revisionKey(BASELINE),
      candidateKey: revisionKey(BASELINE),
      currency: 'USD'
    })
    expect(join.baseline.state).toBe('ambiguous')
    expect(join.candidate.state).toBe('ambiguous')
    expect(join.baseline.perSuccessMicros).toBeNull()
  })
  it('counts a late duplicate charge once and lets a correction replace it', async () => {
    const fixture = start()
    await delivered(fixture, 'SHOP-2', 'run-cand', usd('2400000'), CANDIDATE, 2)
    const referee = {
      operationId: 'call-1',
      issueKey: 'linear:SHOP-2',
      kind: 'referee' as const
    }
    fixture.charge({ ...referee, micros: '600000' })
    expect(armOf(fixture, CANDIDATE).perSuccessMicros).toBe(3_000_000)
    fixture.charge({ ...referee, micros: '600000' })
    expect(armOf(fixture, CANDIDATE).perSuccessMicros).toBe(3_000_000)
    fixture.charge({ ...referee, micros: '0' })
    expect(armOf(fixture, CANDIDATE)).toMatchObject({
      state: 'complete',
      perSuccessMicros: 2_400_000
    })
    expect(fixture.ledger.chargeHistory('linear:SHOP-2').map(({ micros }) => micros)).toEqual([
      '600000',
      '0'
    ])
  })

  it('reads absent, no-success, no-cost, partial, foreign currency and ambiguous apart', async () => {
    const fixture = start()
    expect(armOf(fixture, BASELINE).state).toBe('absent')
    await delivered(fixture, 'SHOP-1', 'run-base', usd('3200000'), BASELINE, 1)
    fixture.commit(
      'SHOP-3',
      { runId: 'run-unpriced', cost: unavailableCost, definition: BASELINE },
      { pullRequest: { provider: 'github', repo: 'shop/app', number: 3 } }
    )
    await fixture.sync()
    fixture.pullRequest(3, { state: 'closed' })
    fixture.say('SHOP-3', 'task-class', COHORT.taskClass)
    fixture.say('SHOP-3', 'risk', COHORT.risk)
    const partial = armOf(fixture, BASELINE)
    expect(partial.state).toBe('partial')
    expect(partial.missingCharges).toBeGreaterThan(0)
    fixture.commit(
      'SHOP-4',
      {
        runId: 'run-eur',
        cost: { currency: 'EUR', micros: '2400000', quality: 'reported' as const },
        definition: CANDIDATE
      },
      { pullRequest: { provider: 'github', repo: 'shop/app', number: 4 } }
    )
    await fixture.sync()
    fixture.pullRequest(4, { state: 'merged' })
    fixture.passDays(8)
    fixture.say('SHOP-4', 'follow-up-clear')
    fixture.say('SHOP-4', 'task-class', COHORT.taskClass)
    fixture.say('SHOP-4', 'risk', COHORT.risk)
    expect(armOf(fixture, CANDIDATE)).toMatchObject({
      state: 'currency-mismatch',
      perSuccessMicros: null,
      currency: 'EUR'
    })
  })

  it('credits neither revision with an issue both worked on, and drops a success when its follow-up is retracted', async () => {
    const fixture = start()
    fixture.commit(
      'SHOP-1',
      { runId: 'run-base', cost: usd('3200000'), definition: BASELINE },
      { pullRequest: { provider: 'github', repo: 'shop/app', number: 1 } }
    )
    fixture.commit(
      'SHOP-1',
      { runId: 'run-cand', cost: usd('2400000'), definition: CANDIDATE },
      { pullRequest: { provider: 'github', repo: 'shop/app', number: 1 } }
    )
    await fixture.sync()
    fixture.pullRequest(1, { state: 'merged' })
    fixture.passDays(8)
    fixture.say('SHOP-1', 'follow-up-clear')
    fixture.say('SHOP-1', 'task-class', COHORT.taskClass)
    fixture.say('SHOP-1', 'risk', COHORT.risk)
    expect(armOf(fixture, BASELINE)).toMatchObject({ state: 'ambiguous', excludedIssues: 1 })
    expect(armOf(fixture, CANDIDATE)).toMatchObject({ state: 'ambiguous', excludedIssues: 1 })

    const other = start()
    await delivered(other, 'SHOP-2', 'run-cand', usd('2400000'), CANDIDATE, 2)
    expect(armOf(other, CANDIDATE).state).toBe('complete')
    const clear = other.ledger
      .observations({ retracted: false })
      .find(({ fact }) => fact === 'follow-up-clear')
    expect(clear).toBeDefined()
    other.ledger.write(() => {
      other.ledger.retract(clear!.id, 'owner', 'Looked too early.', other.clock)
    })
    expect(armOf(other, CANDIDATE)).toMatchObject({ state: 'no-success', successes: 0 })
  })
})
