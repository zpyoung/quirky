/**
 * What an execution host can prove about a worker a bot launched and claimed. The host keeps the
 * claim; a caller only ever holds its opaque token, so nothing a caller sends names a process.
 */

export type BotWorkerProbe =
  | { state: 'live'; ptyId: string | null }
  /** Proven gone: the session, its lease or its PTY execution ended or was replaced. */
  | { state: 'exited'; reason: string }
  /** Can't be told apart from live: no proof now, an older host, or a refused claim. */
  | { state: 'unverifiable'; reason: string }

export type BotWorkerStopOutcome =
  | { state: 'stopped' }
  | { state: 'exited'; reason: string }
  /** Nothing was stopped, because the claim or the process it names couldn't be proven. */
  | { state: 'refused'; reason: string }

/** A structured session's lease as the host's record holds it; null when the record is gone. */
export type BotClaimedLease = {
  claimStatus: string
  runtimeFence: number
  death: { kind: string; hostClosed: boolean; ownerFence: number | null } | null
} | null

/**
 * A claimed session against its lease now. Only the claimed lease generation is the worker: a
 * newer generation is another owner, a death counts only when recorded for the claimed one, and a
 * release without that proof is unverifiable rather than an exit.
 */
export function claimedLeaseVerdict(claimedFence: number, lease: BotClaimedLease): BotWorkerProbe {
  if (lease === null) {
    return { state: 'exited', reason: 'session-gone' }
  }
  if (lease.runtimeFence !== claimedFence) {
    return { state: 'exited', reason: 'replaced' }
  }
  if (lease.claimStatus === 'live' || lease.claimStatus === 'reserved') {
    return { state: 'live', ptyId: null }
  }
  if (lease.claimStatus === 'released' && lease.death?.ownerFence === claimedFence) {
    return {
      state: 'exited',
      reason: lease.death.hostClosed ? 'stopped-by-host' : `process-${lease.death.kind}`
    }
  }
  return { state: 'unverifiable', reason: `lease-${lease.claimStatus}` }
}
