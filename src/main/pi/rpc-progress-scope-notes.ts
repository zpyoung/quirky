import { sha256Hex } from '../../shared/sha256'
import type { PiRpcProgressObserver } from './rpc-progress-observer'
import { scopeSuppressionText } from './rpc-progress-guidance-text'
import type { PiCheckpointIngestOutcome } from './rpc-session-progress'

/**
 * Scope-suppression announcements for Pi progress recovery: a verified improvement whose
 * host-observed changed paths do not confirm it for this objective counts as no gain, and
 * the reason is announced once per verified reference. Counts only, never paths. Clearing
 * drops every noted reference, so a new objective, a mode change or a restart never lets a
 * late scope note stand in for fresh evidence.
 */
export class PiScopeSuppressionNotes {
  private readonly noted = new Set<string>()

  constructor(
    private readonly observer: PiRpcProgressObserver,
    private readonly record: (reason: string) => void
  ) {}

  clear(): void {
    this.noted.clear()
  }

  note(outcome: PiCheckpointIngestOutcome): void {
    const evidence = outcome.suppressedGainScope
    if (evidence === null) {
      return
    }
    const key = sha256Hex(JSON.stringify([outcome.reference, evidence.reason]))
    if (this.noted.has(key)) {
      return
    }
    if (this.noted.size >= 128) {
      this.noted.clear()
    }
    this.noted.add(key)
    this.record(`scope:${evidence.reason}`)
    this.observer.announceText(
      scopeSuppressionText(evidence.reason, evidence.changedCount, evidence.outsideCount)
    )
  }
}
