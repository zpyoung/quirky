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

function callFor(sessionId: string, signal?: AbortSignal): HostModuleCall {
  // SAFETY: only the fields the handlers read (scope, signal) are real; the rest is inert.
  return {
    scope: { host: 'host-1', workspace: 'ws-1', session: sessionId, generation: 'gen-1' },
    signal: signal ?? new AbortController().signal
  } as unknown as HostModuleCall
}

function moduleWith(
  source: TrajectoryHistorySource,
  live: () => ReturnType<Parameters<typeof trajectoryHistoryModule>[0]['live']> = () => null
): ReturnType<typeof trajectoryHistoryModule> {
  const service = new TrajectoryHistoryService({ collect: source, timeoutMs: 1000 })
  return trajectoryHistoryModule({ live, history: () => service })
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
})
