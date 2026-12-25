import type { RecoveryWake } from '@quirky/plugin-sdk/recovery-state'

const TICK_MS = 60_000

/** When the background job next looks at waiting runs. Kept in memory, so a new worker knows nothing. */
export class BackgroundTickClock {
  private lastStartedAt: number | null = null

  constructor(readonly workerStartedAt = Date.now()) {}

  noteTick(nowMs: number): void {
    this.lastStartedAt = nowMs
  }

  nextWake(nowMs: number): RecoveryWake {
    if (this.lastStartedAt === null) {
      return { kind: 'unknown' }
    }
    const due = this.lastStartedAt + TICK_MS
    const at = new Date(due).toISOString()
    return nowMs >= due + TICK_MS ? { kind: 'overdue', since: at } : { kind: 'scheduled', at }
  }
}
