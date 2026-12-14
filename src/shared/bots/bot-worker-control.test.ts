import { describe, expect, it } from 'vitest'
import { claimedLeaseVerdict } from './bot-worker-control'

const lease = (patch: Partial<NonNullable<Parameters<typeof claimedLeaseVerdict>[1]>> = {}) => ({
  claimStatus: 'live',
  runtimeFence: 4,
  death: null,
  ...patch
})

describe('a claimed session against its lease', () => {
  it('is the worker only at the claimed lease generation', () => {
    expect(claimedLeaseVerdict(4, lease())).toEqual({ state: 'live', ptyId: null })
    // the same session id resumed under a newer lease is another owner, never the claimed worker
    expect(claimedLeaseVerdict(4, lease({ runtimeFence: 5 }))).toEqual({
      state: 'exited',
      reason: 'replaced'
    })
    expect(claimedLeaseVerdict(4, null)).toEqual({ state: 'exited', reason: 'session-gone' })
  })

  it('counts a death only when recorded for the claimed lease, and nothing else as an exit', () => {
    const died = (ownerFence: number | null, hostClosed = false) =>
      lease({ claimStatus: 'released', death: { kind: 'exit-observed', hostClosed, ownerFence } })
    expect(claimedLeaseVerdict(4, died(4))).toEqual({
      state: 'exited',
      reason: 'process-exit-observed'
    })
    expect(claimedLeaseVerdict(4, died(4, true))).toEqual({
      state: 'exited',
      reason: 'stopped-by-host'
    })
    expect(claimedLeaseVerdict(4, died(3))).toEqual({
      state: 'unverifiable',
      reason: 'lease-released'
    })
    expect(claimedLeaseVerdict(4, died(null))).toEqual({
      state: 'unverifiable',
      reason: 'lease-released'
    })
    expect(claimedLeaseVerdict(4, lease({ claimStatus: 'conflicted' }))).toEqual({
      state: 'unverifiable',
      reason: 'lease-conflicted'
    })
  })
})
