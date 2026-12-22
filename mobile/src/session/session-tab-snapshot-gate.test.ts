import { describe, expect, it } from 'vitest'
import {
  acceptSessionSnapshot,
  applyClosedTabTombstones,
  confirmsMirroredTabSelection,
  type AppliedSnapshotMarker
} from './session-tab-snapshot-gate'

describe('acceptSessionSnapshot', () => {
  it.each([
    [
      'accepts a newer version from the same publisher and advances the floor',
      5,
      { publicationEpoch: 'renderer:a', snapshotVersion: 6 },
      true,
      { epoch: 'renderer:a', version: 6 }
    ],
    [
      'rejects a strictly older version from the same publisher without moving the floor',
      42,
      { publicationEpoch: 'renderer:a', snapshotVersion: 41 },
      false,
      { epoch: 'renderer:a', version: 42 }
    ],
    // Polling repeats the cached version, and reprocessing is what runs the tombstone TTL pass.
    [
      'accepts an equal version (reprocess) so close tombstones can expire and clear',
      42,
      { publicationEpoch: 'renderer:a', snapshotVersion: 42 },
      true,
      { epoch: 'renderer:a', version: 42 }
    ],
    [
      'accepts any version from a new publisher (epoch change) and resets the floor',
      99,
      { publicationEpoch: 'headless:b', snapshotVersion: 1 },
      true,
      { epoch: 'headless:b', version: 1 }
    ]
  ])('%s', (_name, version, snapshot, accepted, floor) => {
    const marker: AppliedSnapshotMarker = { epoch: 'renderer:a', version }
    expect(acceptSessionSnapshot(snapshot, marker)).toBe(accepted)
    expect(marker).toEqual(floor)
  })

  it('treats a missing epoch as its own publisher key', () => {
    const marker: AppliedSnapshotMarker = { epoch: null, version: -1 }
    expect(acceptSessionSnapshot({ snapshotVersion: 5 }, marker)).toBe(true)
    // A strictly older snapshot from the same (null) publisher is rejected.
    expect(acceptSessionSnapshot({ snapshotVersion: 4 }, marker)).toBe(false)
    expect(marker).toEqual({ epoch: null, version: 5 })
  })
})

describe('confirmsMirroredTabSelection', () => {
  it('does not treat phone-local persistence as desktop focus confirmation', () => {
    expect(confirmsMirroredTabSelection('mobile-local:abc')).toBe(false)
  })

  it('accepts renderer, headless, and legacy publications as confirmation', () => {
    expect(confirmsMirroredTabSelection('renderer:abc')).toBe(true)
    expect(confirmsMirroredTabSelection('headless:abc')).toBe(true)
    expect(confirmsMirroredTabSelection()).toBe(true)
  })
})

describe('applyClosedTabTombstones', () => {
  const tab = (id: string): { id: string } => ({ id })

  it('returns the tabs untouched when there are no tombstones', () => {
    const tabs = [tab('a'), tab('b')]
    expect(applyClosedTabTombstones(tabs, new Map(), 1000)).toBe(tabs)
  })

  it('suppresses a tombstoned tab while it is still present and not expired', () => {
    const tombstones = new Map([['a', 5000]])
    const result = applyClosedTabTombstones([tab('a'), tab('b')], tombstones, 1000)
    expect(result.map((t) => t.id)).toEqual(['b'])
    // Still present in the publisher snapshot → tombstone retained for next time.
    expect(tombstones.has('a')).toBe(true)
  })

  it('clears the tombstone once the publisher snapshot no longer includes the tab', () => {
    const tombstones = new Map([['a', 5000]])
    const result = applyClosedTabTombstones([tab('b')], tombstones, 1000)
    expect(result.map((t) => t.id)).toEqual(['b'])
    expect(tombstones.has('a')).toBe(false)
  })

  it('stops suppressing and clears an expired tombstone even if still present', () => {
    const tombstones = new Map([['a', 5000]])
    const result = applyClosedTabTombstones([tab('a'), tab('b')], tombstones, 5000)
    expect(result.map((t) => t.id)).toEqual(['a', 'b'])
    expect(tombstones.has('a')).toBe(false)
  })
})
