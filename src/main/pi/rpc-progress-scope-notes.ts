import { sha256Hex } from '../../shared/sha256'
import type { PiRpcProgressObserver } from './rpc-progress-observer'
import { outsideScopeText, scopeSuppressionText } from './rpc-progress-guidance-text'
import type { PiCheckpointIngestOutcome } from './rpc-session-progress'

/**
 * Scope announcements for Pi progress recovery, once per verified reference and channel:
 * a verified improvement whose host-observed changed paths do not confirm it for this
 * objective counts as no gain, and confirmed out-of-scope work with unchanged or failed
 * checks is recorded the same way. Observational only: no gain, correction, prompt or
 * restore ever follows from these notes. Counts only, never paths. Clearing drops every
 * noted reference, so a new objective, a mode change or a restart never lets a late scope
 * note stand in for fresh evidence.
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

  private claim(channel: string, reference: string, reason: string): boolean {
    const key = sha256Hex(JSON.stringify([channel, reference, reason]))
    if (this.noted.has(key)) {
      return false
    }
    if (this.noted.size >= 128) {
      this.noted.clear()
    }
    this.noted.add(key)
    return true
  }

  note(outcome: PiCheckpointIngestOutcome): void {
    const suppressed = outcome.suppressedGainScope
    if (suppressed !== null && this.claim('gain', outcome.reference, suppressed.reason)) {
      this.record(`scope:${suppressed.reason}`)
      this.observer.announceText(
        scopeSuppressionText(suppressed.reason, suppressed.changedCount, suppressed.outsideCount)
      )
      return
    }
    const outside = outcome.outsideScope
    if (outside !== null && this.claim('outside', outcome.reference, outside.reason)) {
      this.record(`scope_outside:${outside.reason}`)
      this.observer.announceText(
        outsideScopeText(outside.reason, outside.changedCount, outside.outsideCount)
      )
    }
  }
}
