import { describe, expect, it, vi } from 'vitest'
import { createCheckpointDeltaTracker, type PiCheckpointSnapshot } from './rpc-session-progress'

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
      { reference: 'rev-1', outcomes: [failed] },
      { reference: 'rev-2', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    expect(first).toMatchObject({ delta: 'unknown', reference: 'rev-1' })
    first?.commit?.()
    const peeked = await tracker.delta()
    expect(peeked).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    const again = await tracker.delta()
    expect(again).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    peeked?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
  })

  it('rejects a late commit after a reset instead of resurrecting the baseline', async () => {
    const tracker = trackerOf([
      { reference: 'rev-1', outcomes: [failed] },
      { reference: 'rev-2', outcomes: [passed] }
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
      { reference: 'rev-1', outcomes: [failed] },
      { reference: 'rev-2', outcomes: [passed, other] },
      { reference: 'rev-3', outcomes: [passed, otherPassed] }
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
      { reference: 'rev-1', outcomes: [failed] },
      null,
      { reference: 'rev-2', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    expect(await tracker.delta()).toBeNull()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
    expect(await tracker.delta(false)).toBeNull()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
  })
})
