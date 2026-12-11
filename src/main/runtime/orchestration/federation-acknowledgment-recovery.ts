import { federationRelayRetryDelayMs } from './federation-relay-scheduler'

type PendingAcknowledgment = { dispatchId: string; rowId: number }
type Retry = { failures: number; due: number }

export class FederationAcknowledgmentRecovery {
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight: Promise<void> | null = null
  private readonly retries = new Map<string, Retry>()
  private cursor = 0
  private generation = 0

  constructor(
    private readonly deps: {
      findNextAfter: (afterRowId: number) => PendingAcknowledgment | undefined
      sync: (dispatchId: string) => Promise<unknown>
      acknowledgedThrough: (dispatchId: string) => number | null
    }
  ) {}

  ensure(): void {
    if (this.inFlight || this.timer) {
      return
    }
    const attempt = this.recoverNext(this.generation).catch((error: unknown) => {
      console.warn('[orchestration] terminal federation acknowledgment recovery failed', error)
    })
    this.inFlight = attempt
    void attempt.finally(() => {
      if (this.inFlight === attempt) {
        this.inFlight = null
      }
    })
  }

  reset(): void {
    this.generation += 1
    clearTimeout(this.timer)
    this.timer = undefined
    this.inFlight = null
    this.retries.clear()
    this.cursor = 0
  }

  private nextDue(now: number): PendingAcknowledgment | { waitMs: number } | null {
    const seen = new Set<string>()
    let cursor = this.cursor
    let wrapped = cursor === 0
    let earliest = Infinity
    for (;;) {
      const match = this.deps.findNextAfter(cursor)
      if (!match) {
        if (wrapped) {
          break
        }
        cursor = 0
        wrapped = true
        continue
      }
      if (seen.has(match.dispatchId)) {
        break
      }
      const due = this.retries.get(match.dispatchId)?.due ?? 0
      if (due <= now) {
        return match
      }
      seen.add(match.dispatchId)
      earliest = Math.min(earliest, due)
      cursor = match.rowId
    }
    for (const dispatchId of this.retries.keys()) {
      if (!seen.has(dispatchId)) {
        this.retries.delete(dispatchId)
      }
    }
    return seen.size ? { waitMs: earliest - now } : null
  }

  private async recoverNext(generation: number): Promise<void> {
    const next = this.nextDue(Date.now())
    if (!next) {
      return
    }
    if ('waitMs' in next) {
      this.schedule(next.waitMs)
      return
    }
    this.cursor = next.rowId
    const before = this.deps.acknowledgedThrough(next.dispatchId)
    const synced = await this.deps.sync(next.dispatchId).then(
      () => true,
      () => false
    )
    if (generation !== this.generation) {
      return
    }
    const progressed =
      synced &&
      (this.deps.findNextAfter(next.rowId - 1)?.dispatchId !== next.dispatchId ||
        this.deps.acknowledgedThrough(next.dispatchId) !== before)
    if (progressed) {
      this.retries.delete(next.dispatchId)
    } else {
      const failures = (this.retries.get(next.dispatchId)?.failures ?? 0) + 1
      this.retries.set(next.dispatchId, {
        failures,
        due: Date.now() + federationRelayRetryDelayMs(failures)
      })
    }
    this.schedule(federationRelayRetryDelayMs(0))
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.ensure()
    }, delayMs)
    this.timer.unref?.()
  }
}
