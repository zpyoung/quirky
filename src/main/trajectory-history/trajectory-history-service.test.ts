import { describe, expect, it } from 'vitest'
import { createMemoryTrajectory } from '../../packages/plugin-sdk/trajectory'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import {
  checkEvent,
  editEvent,
  launchEvent,
  settlementEvent,
  toolPair,
  usageEvent,
  type FixtureScope
} from '../../shared/trajectory-history-fixture'
import {
  TrajectoryHistoryService,
  trajectoryStoreHistorySource,
  type TrajectoryCollectResult,
  type TrajectoryHistoryCaller,
  type TrajectoryHistorySource
} from './trajectory-history-service'

const caller: TrajectoryHistoryCaller = { kind: 'person', project: 'project-1', agent: 'pi-bolt' }

function attempt(prefix: string, attemptId: string, recovered: boolean): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt: attemptId }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-bash`, 3, at, `${prefix}-call`, 'bash', 'failure'),
    ...(recovered
      ? [
          editEvent(`${prefix}-edit`, 5, at, 'component-a'),
          checkEvent(`${prefix}-check`, 6, at, 'passed'),
          settlementEvent(`${prefix}-settled`, 7, at, 'success')
        ]
      : [settlementEvent(`${prefix}-settled`, 6, at, 'failure')])
  ]
}

const events: TrajectoryEvent[] = [
  ...attempt('a', 'attempt-recovered', true),
  ...attempt('b', 'attempt-failed', false)
]

function serviceWith(source: TrajectoryHistorySource): TrajectoryHistoryService {
  return new TrajectoryHistoryService({ collect: source, timeoutMs: 1000 })
}

describe('TrajectoryHistoryService parity', () => {
  it('gives identical answers from Observe-collected events and the portable store', async () => {
    const memory = createMemoryTrajectory()
    await memory.accept(events)
    const fromEvents = serviceWith(async () => ({ status: 'ok', events }))
    const fromStore = serviceWith(trajectoryStoreHistorySource(memory, 'project-1', 'host-1'))
    const timelineA = await fromEvents.timeline(caller, { limit: 10 })
    const timelineB = await fromStore.timeline(caller, { limit: 10 })
    expect(timelineA).toEqual(timelineB)
    const compareArgs = [
      caller,
      { run: 'run-1', attempt: 'attempt-recovered' },
      { run: 'run-1', attempt: 'attempt-failed' }
    ] as const
    expect(await fromEvents.compare(...compareArgs)).toEqual(
      await fromStore.compare(...compareArgs)
    )
    expect(await fromEvents.similar(caller, { failureTool: 'bash' })).toEqual(
      await fromStore.similar(caller, { failureTool: 'bash' })
    )
  })

  it('keeps unavailable distinct from a real zero', async () => {
    const disabled = serviceWith(async () => ({
      status: 'unavailable' as const,
      reason: 'history_disabled' as const,
      detail: 'Observe is off.'
    }))
    const refused = await disabled.timeline(caller, {})
    expect(refused.status).toBe('unavailable')
    const empty = serviceWith(async () => ({ status: 'ok' as const, events: [] }))
    const zero = await empty.timeline(caller, {})
    expect(zero.status).toBe('ok')
    if (zero.status === 'ok') {
      expect(zero.value.totalAttempts).toBe(0)
    }
  })

  it('guards every page against grant loss and deletion', async () => {
    let calls = 0
    const revoked = serviceWith(async () => {
      calls += 1
      return calls === 1
        ? { status: 'ok' as const, events }
        : {
            status: 'unavailable' as const,
            reason: 'revoked' as const,
            detail: 'Grant ended.'
          }
    })
    const first = await revoked.timeline(caller, { limit: 1 })
    expect(first.status).toBe('ok')
    if (first.status !== 'ok') {
      throw new Error('expected first page')
    }
    const second = await revoked.timeline(caller, { limit: 1, cursor: first.value.cursor })
    expect(second.status).toBe('unavailable')
    if (second.status === 'unavailable') {
      expect(second.reason).toBe('revoked')
    }

    let deletedCalls = 0
    const deleted = serviceWith(async () => {
      deletedCalls += 1
      return deletedCalls === 1
        ? { status: 'ok' as const, events }
        : { status: 'ok' as const, events: [] }
    })
    const deletedFirst = await deleted.timeline(caller, { limit: 1 })
    if (deletedFirst.status !== 'ok') {
      throw new Error('expected first page')
    }
    const afterDelete = await deleted.timeline(caller, {
      limit: 1,
      cursor: deletedFirst.value.cursor
    })
    expect(afterDelete.status).toBe('unavailable')
    if (afterDelete.status === 'unavailable') {
      expect(afterDelete.reason).toBe('invalid_cursor')
    }
  })

  it('times out a slow collection instead of answering late', async () => {
    const slow = new TrajectoryHistoryService({
      timeoutMs: 5,
      collect: () => Promise.withResolvers<TrajectoryCollectResult>().promise
    })
    const timedOut = await slow.timeline(caller, {})
    expect(timedOut.status).toBe('unavailable')
    if (timedOut.status === 'unavailable') {
      expect(timedOut.reason).toBe('timeout')
    }
  })

  it('does not leak steps for a foreign comparison reference', async () => {
    const service = serviceWith(async () => ({ status: 'ok' as const, events }))
    const compared = await service.compare(
      caller,
      { run: 'run-foreign', attempt: 'attempt-x' },
      { run: 'run-1', attempt: 'attempt-recovered' }
    )
    expect(compared.status).toBe('unavailable')
    expect(JSON.stringify(compared)).not.toContain('tool:bash')
  })
})
