import type { Command, Context } from '@quirky/plugin-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runsGetResult, runsListResult } from '../contracts/pipelines-exports-v1'
import { runsEvidenceResult } from '../contracts/pipelines-exports-v2'
import type { EvidenceRecord } from '../contracts/replay-records-v2'
import { createFakeScopePort } from '../engine/scope-port'
import { DefinitionLibrary } from '../library/definition-library'
import { registerProviderCommands } from '../worker-providers'
import {
  AUDIT_ONLY_MARKER,
  FIXTURE_PROJECT,
  SEEDED_SECRET,
  TwoRepositoryRun
} from './two-repository-run-fixture'

const opened: TwoRepositoryRun[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const fixture of opened.splice(0)) {
    fixture.dispose()
  }
})

function launchable(keepContent = true): TwoRepositoryRun {
  const fixture = new TwoRepositoryRun(keepContent)
  opened.push(fixture)
  return fixture
}

const approvalStage = {
  id: 'first-draft',
  name: 'First draft',
  prompt: 'Draft it.',
  gate: { kind: 'approval' as const }
}

/**
 * The shipped worker's own commands over this fixture's store, granted to one plugin caller.
 * The database close every handler runs is stubbed, as in worker-providers.test.ts, so the
 * fixture stays open for the next read.
 */
function publicBoundary(fixture: TwoRepositoryRun) {
  const commands = new Map()
  vi.spyOn(fixture.db, 'close').mockImplementation(() => {})
  registerProviderCommands(
    {
      command: (name: string, handler: Command) => {
        commands.set(name, handler)
      },
      on() {},
      workflow() {}
    },
    {
      openContextDb: async () => ({
        db: fixture.db,
        runs: fixture.runs,
        library: new DefinitionLibrary(fixture.db, { persistFiles: false }),
        history: fixture.runs.history,
        approved: new Set([FIXTURE_PROJECT])
      }),
      requireProject: (approved, key) => {
        if (!approved.has(key)) {
          throw new Error('scope_denied')
        }
        return key
      },
      syncProjectUsage: async () => {},
      resumedAt: () => null
    }
  )
  const caller = (projectKeys: string[]): Context =>
    // SAFETY: these handlers read only the invocation grant; the rest of Context is unused here.
    ({
      invocation: { kind: 'plugin', subject: 'quirky.evaluations', projectKeys }
    }) as unknown as Context
  const granted = caller([FIXTURE_PROJECT])
  const invoke = (name: string, input: unknown, context: Context = granted) => {
    const handler = commands.get(`provide.${name}`)
    if (!handler) {
      throw new Error(`Unknown command: ${name}`)
    }
    return handler(context, input)
  }
  return { caller, invoke }
}

function recordsOf(fixture: TwoRepositoryRun, kind: EvidenceRecord['record']) {
  return fixture.runs.replay.ledger
    .records(FIXTURE_PROJECT, fixture.runId)
    .filter((record) => record.record === kind)
}

/**
 * One real run on the two fixture repositories: parallel build, a reviewer pass and a
 * reviewer rejection of the same service commit, a finding, a fix reset that changes the
 * committed head, and a fresh pass on the corrected head.
 */
async function playTrace(keepContent: boolean) {
  const fixture = launchable(keepContent)
  const started = await fixture.engine.apply(FIXTURE_PROJECT, {
    scopeId: 'ws_shop',
    pipelineId: 'ship',
    operationId: 'start-trace',
    goal: `Ship the shop. The token is ${SEEDED_SECRET}`,
    launchContext: {
      acceptanceCriteria: 'Orders are saved.',
      lineage: { purpose: 'replay', parentRunId: 'run_original' },
      requirements: {
        source: 'lab.objectives',
        id: 'shop-orders',
        revision: 'r1',
        digest: '1'.repeat(64),
        snapshot: { id: 'shop-orders@r1', digest: '1'.repeat(64) },
        criteria: [
          { id: 'orders-saved', stages: ['review'] },
          { id: 'orders-listed', stages: [] }
        ]
      }
    }
  })
  fixture.runId = started.runId
  await fixture.launch('build', 'service', 'work')
  await fixture.launch('build', 'web', 'work')
  fixture.commit('web', 'built.txt', 'web built\n')
  fixture.commit('service', 'built.txt', 'service built\n')
  const serviceBuildHead = fixture.head('service')
  const webHead = fixture.head('web')
  await fixture.advance('build', `First hand-over ${AUDIT_ONLY_MARKER}`)
  const firstReviewer = await fixture.launch('review', 'service', 'check')
  await fixture.engine.recordVerdict(FIXTURE_PROJECT, {
    runId: fixture.runId,
    stageId: 'review',
    memberKey: 'service',
    bySessionId: firstReviewer,
    status: 'pass',
    summary: `Looks right ${AUDIT_ONLY_MARKER}`,
    reviewedHeadOid: serviceBuildHead
  })
  const secondReviewer = await fixture.launch('review', 'service', 'check')
  await fixture.engine.recordVerdict(FIXTURE_PROJECT, {
    runId: fixture.runId,
    stageId: 'review',
    memberKey: 'service',
    bySessionId: secondReviewer,
    status: 'fail',
    summary: `Orders vanish ${AUDIT_ONLY_MARKER}`,
    reviewedHeadOid: serviceBuildHead,
    findingKeys: [
      {
        id: 'orders-lost',
        expected: 'A saved order is listed.',
        observed: `The list is empty ${AUDIT_ONLY_MARKER}`,
        reproduction: 'Save an order, then list orders.',
        criterion: 'orders-saved'
      }
    ]
  })
  const webReviewer = await fixture.launch('review', 'web', 'check')
  await fixture.engine.recordVerdict(FIXTURE_PROJECT, {
    runId: fixture.runId,
    stageId: 'review',
    memberKey: 'web',
    bySessionId: webReviewer,
    status: 'pass',
    summary: 'Looks right.',
    reviewedHeadOid: webHead
  })
  await fixture.advance('review')
  await fixture.launch('review', 'service', 'fix')
  fixture.commit('service', 'orders.txt', 'service review fix\n')
  const fixedHead = fixture.head('service')
  const freshReviewer = await fixture.launch('review', 'service', 'check')
  await fixture.engine.recordVerdict(FIXTURE_PROJECT, {
    runId: fixture.runId,
    stageId: 'review',
    memberKey: 'service',
    bySessionId: freshReviewer,
    status: 'pass',
    summary: 'Fixed.',
    reviewedHeadOid: fixedHead
  })
  await fixture.advance('review')
  await fixture.readDiffs()
  fixture.restart()
  return { fixture, serviceBuildHead, fixedHead, webHead }
}

describe('two-repository pipeline trace at the public handoff and replay boundary', () => {
  it('links only the fresh pass to the corrected artifact after rejection, finding and reset', async () => {
    const { fixture, serviceBuildHead, fixedHead, webHead } = await playTrace(true)
    const { invoke } = publicBoundary(fixture)
    const runBefore = fixture.runs.getRun(FIXTURE_PROJECT, fixture.runId)
    if (!runBefore) {
      throw new Error('Expected the run')
    }

    const evidence = runsEvidenceResult.parse(
      await invoke('v2.runs.evidence', { runId: fixture.runId, correlation: true, limit: 200 })
    )
    const correlation = evidence.correlation
    if (!correlation) {
      throw new Error('Expected correlation on the version 2 answer')
    }
    expect(correlation.truncated).toBe(false)
    expect(correlation.unreadableKeys).toEqual([])
    expect(
      correlation.attempts.map(({ stageId, memberKey, attempt }) => [stageId, memberKey, attempt])
    ).toEqual([
      ['build', 'service', 1],
      ['build', 'web', 1],
      ['review', 'service', 1],
      ['review', 'service', 2],
      ['review', 'web', 1],
      ['review', 'web', 2]
    ])

    const build = correlation.attempts.find(
      ({ stageId, memberKey }) => stageId === 'build' && memberKey === 'service'
    )
    expect(build?.coverage).toBe('complete')
    expect(
      build?.checks.map(({ outcome, standing, testedDigest }) => ({
        outcome,
        standing,
        testedDigest
      }))
    ).toEqual([{ outcome: 'passed', standing: 'current', testedDigest: serviceBuildHead }])

    const rejected = correlation.attempts.find(
      ({ stageId, memberKey, attempt }) =>
        stageId === 'review' && memberKey === 'service' && attempt === 1
    )
    expect(rejected?.coverage).toBe('complete')
    expect(rejected?.resetReason).toBe('review-requested')
    expect(rejected?.findingIds).toEqual(['orders-lost'])
    expect(rejected?.testedDigest).toBe(fixedHead)
    expect(
      rejected?.reviews.map(({ outcome, standing, testedDigest }) => ({
        outcome,
        standing,
        testedDigest
      }))
    ).toEqual([
      { outcome: 'passed', standing: 'invalidated', testedDigest: serviceBuildHead },
      { outcome: 'failed', standing: 'invalidated', testedDigest: serviceBuildHead }
    ])

    const serviceChecks = fixture.runs.replay.ledger
      .records(FIXTURE_PROJECT, fixture.runId)
      .flatMap((record) =>
        record.record === 'attempt' &&
        record.stageId === 'review' &&
        record.member.key === 'service' &&
        record.role === 'check'
          ? [record]
          : []
      )
    const fixed = correlation.attempts.find(
      ({ stageId, memberKey, attempt }) =>
        stageId === 'review' && memberKey === 'service' && attempt === 2
    )
    expect(fixed?.coverage).toBe('complete')
    expect(fixed?.resetReason).toBe('review-rejected')
    expect(fixed?.parentAttemptKey).toBe(serviceChecks[1]?.key)
    expect(fixed?.testedDigest).toBe(fixedHead)
    expect(
      fixed?.reviews.map(({ outcome, standing, testedDigest }) => ({
        outcome,
        standing,
        testedDigest
      }))
    ).toEqual([{ outcome: 'passed', standing: 'current', testedDigest: fixedHead }])

    const webReview = correlation.attempts.find(
      ({ stageId, memberKey, attempt }) =>
        stageId === 'review' && memberKey === 'web' && attempt === 1
    )
    expect(webReview?.coverage).toBe('complete')
    expect(
      webReview?.reviews.map(({ outcome, standing, testedDigest }) => ({
        outcome,
        standing,
        testedDigest
      }))
    ).toEqual([{ outcome: 'passed', standing: 'current', testedDigest: webHead }])

    // Web was carried into the reset round without a relaunch. The gate rechecked its
    // unchanged head at the final advance, so attempt 2 holds that recheck but no verdict:
    // partial because no session started for it there.
    const webCarried = correlation.attempts.find(
      ({ stageId, memberKey, attempt }) =>
        stageId === 'review' && memberKey === 'web' && attempt === 2
    )
    expect(webCarried?.coverage).toBe('partial')
    expect(webCarried?.parentAttemptKey).toBeNull()
    expect(webCarried?.resetReason).toBeNull()
    expect(webCarried?.testedDigest).toBe(webHead)
    expect(
      webCarried?.checks.map(({ outcome, standing, testedDigest }) => ({
        outcome,
        standing,
        testedDigest
      }))
    ).toEqual([{ outcome: 'passed', standing: 'current', testedDigest: webHead }])
    expect(webCarried?.reviews).toEqual([])
    expect(webCarried?.findingIds).toEqual([])

    const currentServicePasses = correlation.attempts
      .filter(({ memberKey }) => memberKey === 'service')
      .flatMap(({ stageId, reviews }) =>
        reviews
          .filter(({ outcome, standing }) => outcome === 'passed' && standing === 'current')
          .map(({ testedDigest }) => [stageId, testedDigest])
      )
    expect(currentServicePasses).toEqual([['review', fixedHead]])

    const repeated = runsEvidenceResult.parse(
      await invoke('v2.runs.evidence', { runId: fixture.runId, correlation: true, limit: 200 })
    )
    expect(repeated.correlation).toEqual(correlation)

    const plain = runsEvidenceResult.parse(
      await invoke('v2.runs.evidence', { runId: fixture.runId, limit: 200 })
    )
    expect('correlation' in plain).toBe(false)
    const fixAttempt = plain.records.flatMap((record) =>
      record.record === 'attempt' && record.role === 'fix' ? [record] : []
    )
    expect(fixAttempt).toMatchObject([{ resetReason: 'review-rejected', attempt: 2 }])

    const v1 = runsGetResult.parse(await invoke('runs.get', { runId: fixture.runId }))
    expect(v1.run.runId).toBe(fixture.runId)
    expect(JSON.stringify(v1)).not.toContain('correlation')
    expect(v1.stages.map(({ stageId, status }) => [stageId, status]).toSorted()).toEqual([
      ['build', 'passed'],
      ['review', 'passed']
    ])
    const listed = runsListResult.parse(await invoke('runs.list', {}))
    expect(listed.runs.map(({ runId }) => runId)).toContain(fixture.runId)

    const runAfter = fixture.runs.getRun(FIXTURE_PROJECT, fixture.runId)
    expect(runAfter?.revision).toBe(runBefore.revision)
    expect(
      Object.values(runAfter?.stages ?? {})
        .map(({ status }) => status)
        .toSorted()
    ).toEqual(['passed', 'passed'])

    const denied = publicBoundary(fixture).caller(['project:other'])
    await expect(
      invoke('v2.runs.evidence', { runId: fixture.runId, correlation: true }, denied)
    ).rejects.toThrow('scope_denied')
    await expect(
      invoke('v2.runs.evidence', { runId: 'run-unknown', correlation: true })
    ).rejects.toThrow('not_found')

    const published = JSON.stringify(evidence)
    expect(published).not.toContain(AUDIT_ONLY_MARKER)
    expect(published).not.toContain(SEEDED_SECRET)
    expect(published).not.toContain('Orders vanish')
    expect(published).not.toContain('The list is empty')
    expect(published).not.toContain('First hand-over')

    const workerBodies = recordsOf(fixture, 'attempt').flatMap((record) =>
      record.record === 'attempt' ? record.allowedArtifacts.map(({ id }) => fixture.body(id)) : []
    )
    expect(workerBodies.join('\n')).not.toContain(AUDIT_ONLY_MARKER)
    expect(workerBodies.join('\n')).not.toContain(SEEDED_SECRET)
    const audited = fixture.db.db
      .prepare("SELECT kind FROM run_artifacts WHERE audience = 'audit' AND instr(body, ?) > 0")
      .all(AUDIT_ONLY_MARKER)
    const auditedKinds = new Set(audited.map(({ kind }) => kind))
    expect(auditedKinds.has('handoff-note')).toBe(true)
    expect(auditedKinds.has('finding')).toBe(true)
    expect(auditedKinds.has('review-summary')).toBe(true)
  })

  it('still links the corrected pass when the optional content store is disabled', async () => {
    const { fixture, serviceBuildHead, fixedHead } = await playTrace(false)
    const { invoke } = publicBoundary(fixture)
    const evidence = runsEvidenceResult.parse(
      await invoke('v2.runs.evidence', { runId: fixture.runId, correlation: true, limit: 200 })
    )
    const attempts = evidence.correlation?.attempts ?? []
    const rejected = attempts.find(
      ({ stageId, memberKey, attempt }) =>
        stageId === 'review' && memberKey === 'service' && attempt === 1
    )
    expect(rejected?.reviews.map(({ outcome, standing }) => [outcome, standing])).toEqual([
      ['passed', 'invalidated'],
      ['failed', 'invalidated']
    ])
    expect(rejected?.reviews.map(({ testedDigest }) => testedDigest)).toEqual([
      serviceBuildHead,
      serviceBuildHead
    ])
    const fixed = attempts.find(
      ({ stageId, memberKey, attempt }) =>
        stageId === 'review' && memberKey === 'service' && attempt === 2
    )
    expect(
      fixed?.reviews.map(({ outcome, standing, testedDigest }) => ({
        outcome,
        standing,
        testedDigest
      }))
    ).toEqual([{ outcome: 'passed', standing: 'current', testedDigest: fixedHead }])
    const v1 = runsGetResult.parse(await invoke('runs.get', { runId: fixture.runId }))
    expect(v1.stages.map(({ status }) => status).toSorted()).toEqual(['passed', 'passed'])
  })

  it('reports a refused child launch at partial coverage instead of inventing its output', async () => {
    const fixture = launchable()
    await fixture.start([approvalStage])
    const handle = fixture.workstreams.handle.bind(fixture.workstreams)
    vi.spyOn(fixture.workstreams, 'handle').mockImplementation((projectKey, name, input) =>
      name === 'scope.startWorker'
        ? {
            status: 'refused',
            operationId: 'start-agent',
            code: 'peer_unreachable',
            reason: 'The computer is offline.'
          }
        : handle(projectKey, name, input)
    )
    await expect(
      fixture.engine.launchStageWorker(FIXTURE_PROJECT, {
        runId: fixture.runId,
        stageId: approvalStage.id,
        memberKey: 'web',
        role: 'work',
        operationId: 'start-agent',
        enabledAgents: [{ agent: 'claude', defaultModel: 'opus', isStructuredNativeChat: true }]
      })
    ).rejects.toThrow('peer_unreachable')

    const { invoke } = publicBoundary(fixture)
    const evidence = runsEvidenceResult.parse(
      await invoke('v2.runs.evidence', { runId: fixture.runId, correlation: true, limit: 200 })
    )
    const missing = evidence.correlation?.attempts.find(({ memberKey }) => memberKey === 'web')
    expect(missing?.stageId).toBe(approvalStage.id)
    expect(missing?.coverage).toBe('partial')
    expect(missing?.testedDigest).toBeNull()
    expect(missing?.checks).toEqual([])
    expect(missing?.reviews).toEqual([])
    const v1 = runsGetResult.parse(await invoke('runs.get', { runId: fixture.runId }))
    expect(v1.run.runId).toBe(fixture.runId)
  })

  it('applies a settled decision event once when the same event is delivered twice', async () => {
    const fixture = launchable()
    const stageId = 'final-review'
    await fixture.start([
      {
        id: stageId,
        name: stageId,
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 1,
          check: { prompt: 'Review it.' },
          fix: { prompt: 'Fix it.' }
        }
      }
    ])
    const { decisionId } = await fixture.engine.recordVerdict(FIXTURE_PROJECT, {
      runId: fixture.runId,
      stageId,
      memberKey: 'service',
      bySessionId: await fixture.launch(stageId, 'service', 'check'),
      status: 'fail',
      reviewedHeadOid: fixture.head('service'),
      findingKeys: ['orders lost']
    })
    fixture.workstreams.settleDecision({
      scopeId: 'ws_shop',
      decisionId: decisionId ?? '',
      optionId: 'accept',
      text: null,
      settledBy: 'owner'
    })
    const { events } = await createFakeScopePort(fixture.workstreams).changes(FIXTURE_PROJECT, {
      scopeId: 'ws_shop'
    })
    const event = events.at(-1)
    if (!event) {
      throw new Error('Expected the settled decision event')
    }
    expect(await fixture.engine.handleScopeEvent(FIXTURE_PROJECT, event)).toBe(true)
    const keysAfterFirst = fixture.runs.replay.ledger.keys(FIXTURE_PROJECT, fixture.runId).size
    expect(await fixture.engine.handleScopeEvent(FIXTURE_PROJECT, event)).toBe(false)
    expect(fixture.runs.replay.ledger.keys(FIXTURE_PROJECT, fixture.runId).size).toBe(
      keysAfterFirst
    )
    expect(recordsOf(fixture, 'resolution')).toHaveLength(1)
  })
})
