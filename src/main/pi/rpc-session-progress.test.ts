import { describe, expect, it, vi } from 'vitest'
import {
  createCheckpointDeltaTracker,
  progressObservationAnnounce,
  type PiCheckpointSnapshot
} from './rpc-session-progress'

type Outcome = PiCheckpointSnapshot['outcomes'][number]

const failed: Outcome = { id: 'check:a', status: 'failed', evidence: 'failed:r1' }
const passed: Outcome = { id: 'check:a', status: 'passed', evidence: 'passed:100' }

function sourceOf(snaps: (PiCheckpointSnapshot | null)[]) {
  let index = 0
  return vi.fn(async () => {
    const snap = snaps[Math.min(index, snaps.length - 1)] ?? null
    index += 1
    return snap
  })
}

function trackerOf(snaps: (PiCheckpointSnapshot | null)[]) {
  return createCheckpointDeltaTracker({ checkpointSnapshot: sourceOf(snaps) }, 'session-1')
}

describe('createCheckpointDeltaTracker', () => {
  it('peeks without mutating until a validated commit advances the baseline', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    expect(first).toMatchObject({ delta: 'unknown', reference: 'rev-1' })
    first?.commit?.()
    const peeked = await tracker.delta()
    expect(peeked).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    const again = await tracker.delta()
    expect(again).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    expect(peeked?.commit?.()).toBe(false)
    expect(again?.commit?.()).toBe(true)
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
  })

  it('rejects a late commit after a reset instead of resurrecting the baseline', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const late = await tracker.delta()
    expect(late).toMatchObject({ delta: 'improved' })
    tracker.reset()
    late?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
  })

  it('expires the baseline when requirements change, then adopts the new set on commit', async () => {
    const other: Outcome = { id: 'check:b', status: 'failed', evidence: 'failed:r2' }
    const otherPassed: Outcome = { id: 'check:b', status: 'passed', evidence: 'passed:200' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed, other] },
      { objective: 'obj-1', reference: 'rev-3', outcomes: [passed, otherPassed] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const changed = await tracker.delta()
    expect(changed).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
    changed?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'improved', reference: 'rev-3' })
  })

  it('expires the baseline on a missing snapshot or a disabled read', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      null,
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    expect(await tracker.delta()).toBeNull()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
    expect(await tracker.delta(false)).toBeNull()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
  })
  it('rejects a late null after reset without erasing a newer baseline', async () => {
    const pending: ((snap: PiCheckpointSnapshot | null) => void)[] = []
    const source = vi.fn(
      (_sessionId: string) =>
        new Promise<PiCheckpointSnapshot | null>((resolve) => {
          pending.push(resolve)
        })
    )
    const tracker = createCheckpointDeltaTracker({ checkpointSnapshot: source }, 'session-1')
    const firstRead = tracker.delta()
    pending[0]?.({ objective: 'obj-1', reference: 'rev-1', outcomes: [failed] })
    const first = await firstRead
    expect(first?.commit?.()).toBe(true)
    const lateRead = tracker.delta()
    tracker.reset()
    const freshRead = tracker.delta()
    pending[2]?.({ objective: 'obj-1', reference: 'rev-2', outcomes: [passed] })
    const fresh = await freshRead
    expect(fresh).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
    expect(fresh?.commit?.()).toBe(true)
    pending[1]?.(null)
    expect(await lateRead).toBeNull()
    const probe = tracker.delta()
    pending[3]?.({ objective: 'obj-1', reference: 'rev-3', outcomes: [failed] })
    expect(await probe).toMatchObject({ delta: 'worse' })
  })

  it('rejects out-of-order overlapping reads and their commits', async () => {
    const pending: ((snap: PiCheckpointSnapshot | null) => void)[] = []
    const source = vi.fn(
      (_sessionId: string) =>
        new Promise<PiCheckpointSnapshot | null>((resolve) => {
          pending.push(resolve)
        })
    )
    const tracker = createCheckpointDeltaTracker({ checkpointSnapshot: source }, 'session-1')
    const baseRead = tracker.delta()
    pending[0]?.({ objective: 'obj-1', reference: 'rev-0', outcomes: [failed] })
    const base = await baseRead
    expect(base?.commit?.()).toBe(true)
    const firstRead = tracker.delta()
    const secondRead = tracker.delta()
    pending[2]?.({ objective: 'obj-1', reference: 'rev-2', outcomes: [passed] })
    const second = await secondRead
    expect(second).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    expect(second?.commit?.()).toBe(true)
    pending[1]?.({ objective: 'obj-1', reference: 'rev-3', outcomes: [failed] })
    expect(await firstRead).toBeNull()
    const probe = tracker.delta()
    pending[3]?.({ objective: 'obj-1', reference: 'rev-2', outcomes: [passed] })
    expect(await probe).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
  })

  it('refuses cross-objective comparison and adopts only on validated commit', async () => {
    const failedAgain: Outcome = { id: 'check:a', status: 'failed', evidence: 'failed:r9' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-2', reference: 'rev-2', outcomes: [passed] },
      { objective: 'obj-2', reference: 'rev-3', outcomes: [failedAgain] },
      { objective: 'obj-2', reference: 'rev-4', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const switched = await tracker.delta()
    expect(switched).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
    switched?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'worse' })
  })

  it('does not call passing-to-unknown a regression', async () => {
    const unknownNow: Outcome = { id: 'check:a', status: 'unknown', evidence: 'unknown:pending' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [passed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [unknownNow] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'unchanged' })
  })
})

describe('progressObservationAnnounce', () => {
  it('uses activity while a turn is open and a journaled status item after it closes', () => {
    const applied: unknown[] = []
    let openTurnId: string | null = 'turn-1'
    const lane = {
      get openTurnId() {
        return openTurnId
      },
      apply: (events: readonly unknown[]) => {
        applied.push(...events)
      }
    }
    const announce = progressObservationAnnounce(lane, () => 'observe')
    announce('Observation: during turn. No action taken.')
    openTurnId = null
    announce('Observation: progress recovered (spend-without-gain). No action taken.')
    expect(applied).toEqual([
      { type: 'activity', text: 'Observation: during turn. No action taken.' },
      expect.objectContaining({
        type: 'item.update',
        item: expect.stringMatching(/^progress-observation:[0-9a-f]{16}$/),
        scope: 'conversation',
        body: {
          kind: 'status',
          text: 'Observation: progress recovered (spend-without-gain). No action taken.'
        }
      })
    ])
    const offApplied: unknown[] = []
    const off = progressObservationAnnounce(
      {
        openTurnId: null,
        apply: (events: readonly unknown[]) => {
          offApplied.push(...events)
        }
      },
      () => 'off'
    )
    off('Observation: hidden. No action taken.')
    expect(offApplied).toEqual([])
  })
})
