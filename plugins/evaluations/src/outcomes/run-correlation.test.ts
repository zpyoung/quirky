import { afterEach, describe, expect, it } from 'vitest'
import { DeliveryOutcomeFixture } from '../contracts/delivery-outcome-fixture'
import { fixtureRun, RunHistoryFixture } from '../contracts/run-history-fixture'
import { createPipelineRunClient, type RunCorrelation } from '../pipeline-run-client'
import { syncRunHistory } from '../sync/run-history-sync'

const OLD_HEAD = 'a'.repeat(40)
const NEW_HEAD = 'b'.repeat(40)
const fixtures: DeliveryOutcomeFixture[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    fixture.close()
  }
})

function correlationOf(
  runId: string,
  coverage: 'complete' | 'partial' = 'complete'
): RunCorrelation {
  return {
    attempts: [
      {
        runId,
        stageId: 'review',
        memberKey: 'service',
        memberHost: 'local',
        attempt: 1,
        parentAttemptKey: null,
        resetReason: 'review-requested',
        testedDigest: NEW_HEAD,
        coverage,
        checks: [],
        reviews: [
          { key: 'rev_old', outcome: 'passed', standing: 'invalidated', testedDigest: OLD_HEAD }
        ],
        findingIds: ['orders-lost']
      },
      {
        runId,
        stageId: 'review',
        memberKey: 'service',
        memberHost: 'local',
        attempt: 2,
        parentAttemptKey: 'att_review_1',
        resetReason: 'review-rejected',
        testedDigest: NEW_HEAD,
        coverage,
        checks: [],
        reviews: [
          { key: 'rev_new', outcome: 'passed', standing: 'current', testedDigest: NEW_HEAD }
        ],
        findingIds: []
      }
    ],
    unreadableKeys: [],
    truncated: false
  }
}

describe('Evaluations reading version 2 stage correlation', () => {
  it('asks Pipelines for correlation and returns the compared standings', async () => {
    const provider = new RunHistoryFixture()
    provider.runsVersion = 2
    provider.commit('project:p1', fixtureRun('run-1'))
    provider.evidence.set('run-1', { correlation: correlationOf('run-1') })
    const sent: { name: string; version: number; input: unknown }[] = []
    const client = createPipelineRunClient(
      {
        send: async (request) => {
          sent.push({ name: request.name, version: request.version, input: request.input })
          return provider.send(request)
        }
      },
      Date.now() + 10_000
    )

    await expect(client.correlation('project:p1', 'run-1')).resolves.toEqual(correlationOf('run-1'))
    expect(sent).toHaveLength(1)
    expect(sent[0]?.name).toBe('runs.evidence')
    expect(sent[0]?.version).toBe(2)
    expect(JSON.stringify(sent[0]?.input)).toContain('"correlation":true')
  })

  it('answers null for an older Pipelines and for a version 2 without correlation', async () => {
    const older = new RunHistoryFixture()
    older.commit('project:p1', fixtureRun('run-1'))
    older.evidence.set('run-1', { correlation: correlationOf('run-1') })
    const olderClient = createPipelineRunClient({ send: older.send }, Date.now() + 10_000)
    await expect(olderClient.correlation('project:p1', 'run-1')).resolves.toBeNull()

    const plain = new RunHistoryFixture()
    plain.runsVersion = 2
    plain.commit('project:p1', fixtureRun('run-1'))
    const plainClient = createPipelineRunClient({ send: plain.send }, Date.now() + 10_000)
    await expect(plainClient.correlation('project:p1', 'run-1')).resolves.toBeNull()
  })

  it('still refuses a denied project instead of reporting no correlation', async () => {
    const client = createPipelineRunClient(
      {
        send: async () => {
          throw new Error('scope_denied')
        }
      },
      Date.now() + 10_000
    )
    await expect(client.correlation('project:p1', 'run-1')).rejects.toThrow('access_denied')
  })

  it('stores the correlation beside the verification read it was read with', async () => {
    const fixture = new DeliveryOutcomeFixture()
    fixtures.push(fixture)
    fixture.commit(
      'SHOP-9',
      { runId: 'run-trace' },
      {
        correlation: correlationOf('run-trace'),
        checks: [{ outcome: 'passed', commit: NEW_HEAD, at: '2026-08-01T10:26:00.000Z' }]
      }
    )
    await fixture.sync()

    const read = fixture.verification.records().reads.find(({ runId }) => runId === 'run-trace')
    expect(read?.correlation).toEqual(correlationOf('run-trace'))
  })

  it('keeps a partial correlation run partly known and an unread correlation unknown', async () => {
    const fixture = new DeliveryOutcomeFixture()
    fixtures.push(fixture)
    fixture.commit(
      'SHOP-10',
      { runId: 'run-partial' },
      {
        correlation: correlationOf('run-partial', 'partial'),
        checks: [{ outcome: 'passed', commit: NEW_HEAD, at: '2026-08-01T10:26:00.000Z' }]
      }
    )
    fixture.commit('SHOP-11', { runId: 'run-plain' }, {})
    await fixture.sync()

    const reads = fixture.verification.records().reads
    const partial = reads.find(({ runId }) => runId === 'run-partial')
    expect(partial?.coverage).toBe('partial')
    expect(partial?.correlation).toEqual(correlationOf('run-partial', 'partial'))
    const plain = reads.find(({ runId }) => runId === 'run-plain')
    expect(plain?.correlation).toBeNull()
  })

  it('refuses correlation answered for another run or carrying another run on an attempt', async () => {
    const wrongPage = createPipelineRunClient(
      {
        send: async () => ({
          available: true,
          result: {
            runId: 'run-other',
            records: [],
            cursor: null,
            correlation: correlationOf('run-1')
          }
        })
      },
      Date.now() + 10_000
    )
    await expect(wrongPage.correlation('project:p1', 'run-1')).resolves.toBeNull()

    const provider = new RunHistoryFixture()
    provider.runsVersion = 2
    provider.commit('project:p1', fixtureRun('run-1'))
    const forged = correlationOf('run-1')
    const [firstAttempt] = forged.attempts
    if (firstAttempt) {
      firstAttempt.runId = 'run-other'
    }
    provider.evidence.set('run-1', { correlation: forged })
    const mismatched = createPipelineRunClient({ send: provider.send }, Date.now() + 10_000)
    await expect(mismatched.correlation('project:p1', 'run-1')).resolves.toBeNull()
  })

  it('discards the pending run read when Pipelines denies the correlation request', async () => {
    const fixture = new DeliveryOutcomeFixture()
    fixtures.push(fixture)
    fixture.commit(
      'SHOP-12',
      { runId: 'run-revoked' },
      {
        correlation: correlationOf('run-revoked'),
        checks: [{ outcome: 'passed', commit: NEW_HEAD, at: '2026-08-01T10:26:00.000Z' }]
      }
    )
    const denied = createPipelineRunClient(
      {
        send: async (request) => {
          if (
            request.name === 'runs.evidence' &&
            JSON.stringify(request.input).includes('"correlation":true')
          ) {
            throw new Error('scope_denied')
          }
          return fixture.provider.send(request)
        }
      },
      Date.now() + 10_000
    )
    fixture.observations.requestFullList(fixture.project)
    await syncRunHistory({
      observations: fixture.observations,
      client: denied,
      projectKey: fixture.project,
      now: () => fixture.clock
    })
    await fixture.collector.readRuns(denied)

    expect(fixture.verification.records().reads).toEqual([])
    expect(fixture.verification.records().records).toEqual([])
  })

  it('discards the pending run read when tracking is revoked during correlation', async () => {
    const fixture = new DeliveryOutcomeFixture()
    fixtures.push(fixture)
    fixture.commit(
      'SHOP-13',
      { runId: 'run-switched-off' },
      {
        correlation: correlationOf('run-switched-off'),
        checks: [{ outcome: 'passed', commit: NEW_HEAD, at: '2026-08-01T10:26:00.000Z' }]
      }
    )
    const revoked = createPipelineRunClient(
      {
        send: async (request) => {
          if (
            request.name === 'runs.evidence' &&
            JSON.stringify(request.input).includes('"correlation":true')
          ) {
            fixture.ledger.write(() => {
              fixture.ledger.setTracking(false)
            })
          }
          return fixture.provider.send(request)
        }
      },
      Date.now() + 10_000
    )
    fixture.observations.requestFullList(fixture.project)
    await syncRunHistory({
      observations: fixture.observations,
      client: revoked,
      projectKey: fixture.project,
      now: () => fixture.clock
    })
    await fixture.collector.readRuns(revoked)

    expect(fixture.verification.records().reads).toEqual([])
    expect(fixture.verification.records().records).toEqual([])
  })

  it('replaces a corrected correlation and clears it when a reread withdraws it', async () => {
    const fixture = new DeliveryOutcomeFixture()
    fixtures.push(fixture)
    const checks = [
      { outcome: 'passed' as const, commit: NEW_HEAD, at: '2026-08-01T10:26:00.000Z' }
    ]
    fixture.commit(
      'SHOP-14',
      { runId: 'run-trace', revision: 1 },
      { correlation: correlationOf('run-trace'), checks }
    )
    await fixture.sync()
    const firstRead = () =>
      fixture.verification.records().reads.find(({ runId }) => runId === 'run-trace')
    expect(firstRead()?.correlation).toEqual(correlationOf('run-trace'))

    const corrected = correlationOf('run-trace')
    const correctedAttempt = corrected.attempts[1]
    if (correctedAttempt) {
      correctedAttempt.reviews = [
        { key: 'rev_corrected', outcome: 'passed', standing: 'current', testedDigest: NEW_HEAD }
      ]
    }
    fixture.commit(
      'SHOP-14',
      { runId: 'run-trace', revision: 2 },
      { correlation: corrected, checks }
    )
    await fixture.sync()
    expect(firstRead()?.correlation).toEqual(corrected)
    expect(JSON.stringify(firstRead()?.correlation)).not.toContain('rev_new')

    fixture.commit('SHOP-14', { runId: 'run-trace', revision: 3 }, { checks })
    await fixture.sync()
    expect(firstRead()?.correlation).toBeNull()
  })

  it('stores no correlation for a cross-version Pipelines that never reached version 2', async () => {
    const fixture = new DeliveryOutcomeFixture()
    fixtures.push(fixture)
    fixture.provider.runsVersion = 1
    fixture.commit('SHOP-15', { runId: 'run-v1' }, { correlation: correlationOf('run-v1') })
    await fixture.sync()

    const read = fixture.verification.records().reads.find(({ runId }) => runId === 'run-v1')
    expect(read?.correlation ?? null).toBeNull()
  })
})
