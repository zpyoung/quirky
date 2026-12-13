/**
 * The exact identity of a worker a bot launched, and what a host can prove about it. Nothing here
 * accepts a guess: a terminal is matched by the handle its launch returned until that proves its
 * PTY id, then by that PTY id, so a reused pane or a reissued handle never reads as the worker.
 */

export type BotWorkerIdentity =
  | { kind: 'structured'; sessionId: string }
  | {
      kind: 'terminal'
      paneKey: string
      worktreeId: string
      launchHandle: string | null
      ptyId: string | null
    }

export type BotWorkerProbe =
  | { state: 'live'; ptyId: string | null }
  /** Proven gone: the session, the pane or its PTY ended. */
  | { state: 'exited'; reason: string }
  /** Can't be told apart from live: an older host, a host that is down, or an unproven identity. */
  | { state: 'unverifiable'; reason: string }

export type BotWorkerStopOutcome =
  | { state: 'stopped' }
  | { state: 'exited'; reason: string }
  /** Nothing was stopped, because the worker's identity or the host's support couldn't be proven. */
  | { state: 'refused'; reason: string }

/** What a host saw in the pane a terminal worker was launched into; null when the pane is gone. */
export type BotTerminalObservation = {
  handle: string
  ptyId: string | null
  connected: boolean
} | null

export function terminalWorkerVerdict(
  expected: Extract<BotWorkerIdentity, { kind: 'terminal' }>,
  observed: BotTerminalObservation
): BotWorkerProbe {
  if (observed === null) {
    return { state: 'exited', reason: 'pane-gone' }
  }
  if (expected.ptyId !== null) {
    if (observed.ptyId !== expected.ptyId) {
      return { state: 'exited', reason: 'pane-reused' }
    }
    return observed.connected
      ? { state: 'live', ptyId: observed.ptyId }
      : { state: 'exited', reason: 'pty-exited' }
  }
  if (expected.launchHandle === null || observed.handle !== expected.launchHandle) {
    return { state: 'unverifiable', reason: 'identity-unproven' }
  }
  if (observed.ptyId === null || !observed.connected) {
    return { state: 'exited', reason: 'pty-exited' }
  }
  return { state: 'live', ptyId: observed.ptyId }
}

/** What a host's session record says about a structured worker's lease; null when it has none. */
export type BotStructuredObservation = {
  claimStatus: 'reserved' | 'live' | 'conflicted' | 'released'
  death: { kind: string; hostClosed: boolean } | null
} | null

export function structuredWorkerVerdict(observed: BotStructuredObservation): BotWorkerProbe {
  if (observed === null) {
    return { state: 'exited', reason: 'session-gone' }
  }
  switch (observed.claimStatus) {
    case 'reserved':
    case 'live':
      return { state: 'live', ptyId: null }
    case 'conflicted':
      return { state: 'unverifiable', reason: 'owner-conflicted' }
    case 'released':
      if (observed.death === null) {
        return { state: 'unverifiable', reason: 'released-without-proof' }
      }
      return {
        state: 'exited',
        reason: observed.death.hostClosed ? 'stopped-by-host' : `process-${observed.death.kind}`
      }
  }
}
