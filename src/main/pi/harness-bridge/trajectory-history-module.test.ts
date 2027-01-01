// Host-module tests for trajectory history (FAB-72/74 review fixes): the bridge call is the
// caller, cost is the caller's own, similar results never recommend the caller's own session,
// a pre-aborted call never starts a collection, and repeated use is bounded.

import { describe, expect, it, vi } from 'vitest'
import type { TrajectoryEvent } from '../../../packages/plugin-sdk/trajectory'
import {
  checkEvent,
  editEvent,
  launchEvent,
  settlementEvent,
  toolPair,
  usageEvent,
  type FixtureScope
} from '../../../shared/trajectory-history-fixture'
import {
  TrajectoryHistoryService,
  type TrajectoryHistorySource
} from '../../trajectory-history/trajectory-history-service'
import type { HostModuleCall } from './host-module'
import type { TrajectoryComparisonProjection, TrajectoryQueryToken } from '../rpc-progress-summary'
import { trajectoryHistoryModule } from './trajectory-history-module'

function sessionEvents(sessionId: string, attemptId: string, usages: number): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt: attemptId, session: sessionId }
  const events: TrajectoryEvent[] = [launchEvent(`launch-${attemptId}`, 1, at)]
  for (let index = 0; index !== usages; index += 1) {
    events.push(usageEvent(`usage-${attemptId}-${index}`, 2 + index, at, { micros: '1000' }))
  }
  const base = 2 + usages
  events.push(
    ...toolPair(`bash-${attemptId}`, base, at, `call-${attemptId}`, 'bash', 'failure'),
    editEvent(`edit-${attemptId}`, base + 2, at, 'component-a'),
    checkEvent(`check-${attemptId}`, base + 3, at, 'passed'),
    settlementEvent(`settled-${attemptId}`, base + 4, at, 'success')
  )
  return events
}

/** Bash fails, then a check passes with no intervention in between: a later success, not a recovery. */
function misleadingAttempt(sessionId: string, attemptId: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt: attemptId, session: sessionId }
  return [
    launchEvent(`launch-${attemptId}`, 1, at),
    usageEvent(`usage-${attemptId}`, 2, at),
    ...toolPair(`bash-${attemptId}`, 3, at, `call-${attemptId}`, 'bash', 'failure'),
    checkEvent(`check-${attemptId}`, 5, at, 'passed'),
    settlementEvent(`settled-${attemptId}`, 6, at, 'success')
  ]
}

function failedInterventionAttempt(sessionId: string, attemptId: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt: attemptId, session: sessionId }
  // Two usages first, so its dedupe signature differs from the verified attempt's.
  return [
    launchEvent(`launch-${attemptId}`, 1, at),
    usageEvent(`usage-${attemptId}-a`, 2, at),
    usageEvent(`usage-${attemptId}-b`, 3, at),
    ...toolPair(`bash-${attemptId}`, 4, at, `call-${attemptId}`, 'bash', 'failure'),
    editEvent(`edit-${attemptId}`, 6, at, 'component-a'),
    checkEvent(`check-${attemptId}`, 7, at, 'failed'),
    settlementEvent(`settled-${attemptId}`, 8, at, 'failure')
  ]
}

function callFor(sessionId: string, signal?: AbortSignal): HostModuleCall {
  // SAFETY: only the fields the handlers read (scope, signal) are real; the rest is inert.
  return {
    scope: { host: 'host-1', workspace: 'ws-1', session: sessionId, generation: 'gen-1' },
    signal: signal ?? new AbortController().signal
  } as unknown as HostModuleCall
}

function moduleWith(
  source: TrajectoryHistorySource,
  live: () => ReturnType<Parameters<typeof trajectoryHistoryModule>[0]['live']> = () => null,
  project?: (
    sessionId: string,
    projection: TrajectoryComparisonProjection | null,
    token: TrajectoryQueryToken | null,
    scope?: string | null
  ) => void
): ReturnType<typeof trajectoryHistoryModule> {
  const service = new TrajectoryHistoryService({ collect: source, timeoutMs: 1000 })
  return trajectoryHistoryModule({ live, history: () => service, ...(project ? { project } : {}) })
}

const bySession =
  (eventsBySession: Record<string, TrajectoryEvent[]>): TrajectoryHistorySource =>
  async (caller) => {
    const sessionId = caller.kind === 'session' ? caller.sessionId : 'person'
    const events = eventsBySession[sessionId] ?? []
    return {
      status: 'ok',
      events,
      project: 'project-1',
      host: 'host-1',
      sessionHandle: caller.kind === 'session' ? sessionId : null
    }
  }

describe('trajectory history host module', () => {
  it('scopes cost to the calling session, never another session in the project', async () => {
    const module = moduleWith(
      bySession({
        'session-a': sessionEvents('session-a', 'attempt-a', 1),
        'session-b': sessionEvents('session-b', 'attempt-b', 3)
      })
    )
    const costA = await module.requests.cost({}, callFor('session-a'))
    const costB = await module.requests.cost({}, callFor('session-b'))
    expect(costA).toMatchObject({ kind: 'ok', source: 'history' })
    expect(costB).toMatchObject({ kind: 'ok', source: 'history' })
    expect(costA).toMatchObject({ kind: 'ok', usd: expect.closeTo(0.001, 6) })
    expect(costB).toMatchObject({ kind: 'ok', usd: expect.closeTo(0.003, 6) })
  })

  it('excludes the caller session from similar results', async () => {
    const all = [
      ...sessionEvents('session-a', 'attempt-own', 1),
      ...sessionEvents('session-b', 'attempt-other', 1)
    ]
    const source: TrajectoryHistorySource = async () => ({
      status: 'ok',
      events: all,
      project: 'project-1',
      host: 'host-1',
      sessionHandle: 'session-a'
    })
    const module = moduleWith(source)
    const similar = await module.requests.similar({ failureTool: 'bash' }, callFor('session-a'))
    expect(similar).toMatchObject({ kind: 'ok' })
    expect(JSON.stringify(similar)).toContain('attempt-other')
    expect(JSON.stringify(similar)).not.toContain('attempt-own')
  })

  it('denies similar results when the own session cannot be proved', async () => {
    const source: TrajectoryHistorySource = async () => ({
      status: 'ok',
      events: sessionEvents('session-a', 'attempt-own', 1),
      project: 'project-1',
      host: 'host-1',
      sessionHandle: null
    })
    const module = moduleWith(source)
    const similar = await module.requests.similar({ failureTool: 'bash' }, callFor('session-a'))
    expect(similar).toEqual({ kind: 'unavailable', reason: 'revoked' })
  })

  it('never starts a collection for a pre-aborted call', async () => {
    const collect = vi.fn<TrajectoryHistorySource>(async () => ({
      status: 'ok',
      events: [],
      project: 'project-1',
      host: 'host-1',
      sessionHandle: 'session-a'
    }))
    const module = moduleWith(collect)
    const aborted = AbortSignal.abort()
    const result = await module.requests.cost({}, callFor('session-a', aborted))
    expect(result).toEqual({ kind: 'unavailable', reason: 'cancelled' })
    expect(collect).not.toHaveBeenCalled()
  })

  it('answers capability-unavailable instead of substituting another session or an empty zero', async () => {
    const module = trajectoryHistoryModule({ live: () => null, history: () => null })
    expect(await module.requests.progress({}, callFor('session-a'))).toEqual({
      kind: 'unavailable',
      reason: 'capability-unavailable'
    })
    expect(await module.requests.cost({}, callFor('session-a'))).toEqual({
      kind: 'unavailable',
      reason: 'capability-unavailable'
    })
  })

  it('bounds repeated calls per chat', async () => {
    const module = moduleWith(bySession({}))
    let last: unknown = null
    for (let index = 0; index !== 21; index += 1) {
      last = await module.requests.timeline({}, callFor('session-a'))
    }
    expect(last).toEqual({ kind: 'unavailable', reason: 'rate_limited' })
  })

  it('bounds each calling chat separately', async () => {
    const module = moduleWith(bySession({}))
    for (let index = 0; index !== 21; index += 1) {
      await module.requests.timeline({}, callFor('session-a'))
    }
    expect(await module.requests.timeline({}, callFor('session-a'))).toEqual({
      kind: 'unavailable',
      reason: 'rate_limited'
    })
    expect(await module.requests.timeline({}, callFor('session-b'))).toMatchObject({ kind: 'ok' })
  })

  type SimilarView =
    | {
        kind: 'ok'
        matches: { ref: { attempt: string }; recovery: string | null; explanations: string[] }[]
      }
    | { kind: 'unavailable'; reason: string }
  type CompareView =
    | {
        kind: 'ok'
        commonSteps: number
        firstDivergence: { leftKey: string | null; rightKey: string | null }
        spend: { sharedPrefixSteps: number }
        coverage: { gaps: string[] }
      }
    | { kind: 'unavailable'; reason: string }

  // The production tool path for FAB-73/74: session-a calls, the corpus is session-b history
  // in the same project plus a foreign project verified attempt that must never surface.
  function corpusModule(
    project?: (
      sessionId: string,
      projection: TrajectoryComparisonProjection | null,
      token: TrajectoryQueryToken | null,
      scope?: string | null
    ) => void,
    generation?: string
  ): ReturnType<typeof trajectoryHistoryModule> {
    const foreignAt: FixtureScope = {
      run: 'run-1',
      attempt: 'attempt-foreign',
      session: 'session-b',
      project: 'other-project'
    }
    const events: TrajectoryEvent[] = [
      ...sessionEvents('session-b', 'attempt-verified-b', 1),
      ...misleadingAttempt('session-b', 'attempt-misleading-b'),
      ...failedInterventionAttempt('session-b', 'attempt-failed-b'),
      ...sessionEvents('session-a', 'attempt-own-a', 1),
      launchEvent('foreign-launch', 1, foreignAt),
      usageEvent('foreign-usage', 2, foreignAt),
      ...toolPair('foreign-bash', 3, foreignAt, 'foreign-call', 'bash', 'failure'),
      editEvent('foreign-edit', 5, foreignAt, 'component-a'),
      checkEvent('foreign-check', 6, foreignAt, 'passed'),
      settlementEvent('foreign-settled', 7, foreignAt, 'success')
    ]
    const source: TrajectoryHistorySource = async () => ({
      status: 'ok',
      events,
      project: 'project-1',
      host: 'host-1',
      sessionHandle: 'session-a'
    })
    const live =
      generation === undefined
        ? () => null
        : () => ({
            version: 1 as const,
            capturedAt: 1,
            generation,
            objective: 0,
            coverage: { complete: true, gaps: [], ending: 'running' },
            totals: { calls: 1, failed: 0, recovered: 0, redundant: 0 },
            attempts: [],
            findings: [],
            context: {
              windowTokens: null,
              usedTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null
            },
            spend: { usd: null, unpricedMessages: true }
          })
    return moduleWith(source, live, project)
  }

  it('returns only the verified recovery to the caller, rejecting the misleading later success', async () => {
    const module = corpusModule()
    const recoveries = await module.requests.recoveries(
      { failureTool: 'bash' },
      callFor('session-a')
    )
    expect(recoveries).toMatchObject({ kind: 'ok' })
    const text = JSON.stringify(recoveries)
    expect(text).toContain('attempt-verified-b')
    expect(text).toContain('independently verified recovery')
    expect(text).not.toContain('attempt-misleading-b')
    expect(text).not.toContain('attempt-failed-b')
    expect(text).not.toContain('attempt-own-a')
    expect(text).not.toContain('attempt-foreign')
  })

  it('ranks the verified recovery above the misleading later success in similar results', async () => {
    const module = corpusModule()
    // SAFETY: host-module request results arrive untyped; SimilarView is the contract shape.
    const similar = (await module.requests.similar(
      { failureTool: 'bash' },
      callFor('session-a')
    )) as SimilarView
    expect(similar).toMatchObject({ kind: 'ok' })
    if (similar.kind !== 'ok') {
      throw new Error('expected similar ok')
    }
    const attempts = similar.matches.map((match) => match.ref.attempt)
    expect(attempts[0]).toBe('attempt-verified-b')
    const misleading = similar.matches.find((match) => match.ref.attempt === 'attempt-misleading-b')
    expect(misleading?.recovery).not.toBe('verified')
    expect(attempts.indexOf('attempt-verified-b')).toBeLessThan(
      attempts.indexOf('attempt-misleading-b')
    )
    const failed = similar.matches.find((match) => match.ref.attempt === 'attempt-failed-b')
    expect(failed?.explanations.join(' ')).toContain('same approach failed')
  })

  it('compares the failed and passing attempts for the caller and refuses a foreign side', async () => {
    const module = corpusModule()
    // SAFETY: host-module request results arrive untyped; CompareView is the contract shape.
    const compared = (await module.requests.compare(
      {
        left: { run: 'run-1', attempt: 'attempt-failed-b' },
        right: { run: 'run-1', attempt: 'attempt-verified-b' }
      },
      callFor('session-a')
    )) as CompareView
    expect(compared).toMatchObject({ kind: 'ok' })
    if (compared.kind !== 'ok') {
      throw new Error('expected compare ok')
    }
    expect(compared.commonSteps).toBeGreaterThan(0)
    expect(compared.firstDivergence.leftKey).not.toBeNull()
    expect(compared.firstDivergence.rightKey).not.toBeNull()
    expect(compared.spend.sharedPrefixSteps).toBeGreaterThanOrEqual(0)
    expect(compared.coverage).toMatchObject({ gaps: expect.any(Array) })
    const foreign = (await module.requests.compare(
      {
        left: { run: 'run-foreign', attempt: 'attempt-foreign' },
        right: { run: 'run-1', attempt: 'attempt-verified-b' }
      },
      callFor('session-a')
    )) as CompareView
    expect(foreign.kind).toBe('unavailable')
    expect(JSON.stringify(foreign)).not.toContain('tool:bash')
  })

  it('answers revoked after the grant ends while live progress still answers', async () => {
    let revoked = false
    const source: TrajectoryHistorySource = async () =>
      revoked
        ? { status: 'unavailable', reason: 'revoked', detail: 'Grant ended.' }
        : {
            status: 'ok',
            events: sessionEvents('session-b', 'attempt-verified-b', 1),
            project: 'project-1',
            host: 'host-1',
            sessionHandle: 'session-a'
          }
    const live = {
      version: 1 as const,
      capturedAt: 1,
      generation: '0:0',
      objective: 0,
      coverage: { complete: true, gaps: [], ending: 'running' },
      totals: { calls: 1, failed: 0, recovered: 0, redundant: 0 },
      attempts: [],
      findings: [],
      context: {
        windowTokens: null,
        usedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null
      },
      spend: { usd: null, unpricedMessages: true }
    }
    const module = moduleWith(source, () => live)
    expect(
      await module.requests.recoveries({ failureTool: 'bash' }, callFor('session-a'))
    ).toMatchObject({ kind: 'ok' })
    revoked = true
    expect(await module.requests.recoveries({ failureTool: 'bash' }, callFor('session-a'))).toEqual(
      {
        kind: 'unavailable',
        reason: 'revoked'
      }
    )
    expect(await module.requests.progress({}, callFor('session-a'))).toMatchObject({
      kind: 'summary'
    })
  })

  it('reports insufficient evidence instead of a stale recovery when history is gone', async () => {
    const module = moduleWith(bySession({ 'session-a': [] }))
    const recoveries = await module.requests.recoveries(
      { failureTool: 'bash' },
      callFor('session-a')
    )
    expect(recoveries).toMatchObject({ kind: 'ok', matches: [], insufficientEvidence: true })
  })

  it('projects a served comparison bound to the live generation with handles only', async () => {
    const projected: (TrajectoryComparisonProjection | null)[] = []
    const module = corpusModule((_sessionId, projection) => {
      projected.push(projection)
    }, 'live-gen-1')
    const compared = await module.requests.compare(
      {
        left: { run: 'run-1', attempt: 'attempt-failed-b' },
        right: { run: 'run-1', attempt: 'attempt-verified-b' }
      },
      callFor('session-a')
    )
    expect(compared).toMatchObject({ kind: 'ok' })
    expect(projected).toHaveLength(1)
    expect(projected[0]).toMatchObject({
      kind: 'compare',
      generation: 'live-gen-1',
      objective: 0,
      seq: 0,
      left: { run: 'run-1', attempt: 'attempt-failed-b' },
      right: { run: 'run-1', attempt: 'attempt-verified-b' }
    })
    const text = JSON.stringify(projected[0])
    expect(text).not.toContain('other-project')
    expect(text).not.toContain('session-b')
    expect(text).not.toContain('attempt-foreign')
  })

  it('projects recoveries, then clears the projection when access is withdrawn', async () => {
    const projected: (TrajectoryComparisonProjection | null)[] = []
    let revoked = false
    const source: TrajectoryHistorySource = async () =>
      revoked
        ? { status: 'unavailable', reason: 'revoked', detail: 'Grant ended.' }
        : {
            status: 'ok',
            events: sessionEvents('session-b', 'attempt-verified-b', 1),
            project: 'project-1',
            host: 'host-1',
            sessionHandle: 'session-a'
          }
    const module = moduleWith(
      source,
      () => null,
      (_sessionId, projection) => {
        projected.push(projection)
      }
    )
    expect(
      await module.requests.recoveries({ failureTool: 'bash' }, callFor('session-a'))
    ).toMatchObject({ kind: 'ok' })
    expect(projected[0]).toMatchObject({ kind: 'similar', mode: 'recoveries' })
    revoked = true
    expect(await module.requests.recoveries({ failureTool: 'bash' }, callFor('session-a'))).toEqual(
      { kind: 'unavailable', reason: 'revoked' }
    )
    expect(projected).toHaveLength(2)
    expect(projected[1]).toBeNull()
  })

  it('clears the projection when history is unavailable and keeps it under rate limiting', async () => {
    const projected: (TrajectoryComparisonProjection | null)[] = []
    const capture = (_sessionId: string, projection: TrajectoryComparisonProjection | null) => {
      projected.push(projection)
    }
    const off = trajectoryHistoryModule({ live: () => null, history: () => null, project: capture })
    expect(await off.requests.similar({ failureTool: 'bash' }, callFor('session-a'))).toEqual({
      kind: 'unavailable',
      reason: 'history_disabled'
    })
    expect(projected).toEqual([null])

    projected.length = 0
    const module = corpusModule(capture)
    const call = {
      left: { run: 'run-1', attempt: 'attempt-failed-b' },
      right: { run: 'run-1', attempt: 'attempt-verified-b' }
    }
    let last: unknown = null
    for (let index = 0; index !== 21; index += 1) {
      last = await module.requests.compare(call, callFor('session-a'))
    }
    expect(last).toEqual({ kind: 'unavailable', reason: 'rate_limited' })
    expect(projected).toHaveLength(20)
    expect(projected.at(-1)).toMatchObject({ kind: 'compare' })
  })

  it.each(['similar', 'recoveries', 'compare'] as const)(
    'never lets a refused %s take the place of the query still running',
    async (name) => {
      const ref = { run: 'run-1', attempt: 'attempt-1' }
      const pair = { left: ref, right: ref }
      const beginQuery = vi.fn(() => ({ seq: 0 }))
      const module = trajectoryHistoryModule({ live: () => null, history: () => null, beginQuery })
      for (let index = 0; index !== 21; index += 1) {
        await module.requests[name](name === 'compare' ? pair : {}, callFor('session-a'))
      }
      expect(beginQuery).toHaveBeenCalledTimes(20)
    }
  )
})
