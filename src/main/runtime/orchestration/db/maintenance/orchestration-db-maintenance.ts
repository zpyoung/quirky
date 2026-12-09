import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { OrchestrationDb } from '../orchestration-db'
import {
  deleteExpiredOrchestrationRows,
  EXPIRED_ROW_SWEEPS,
  FIRST_PASS_RETENTION_AGE,
  listRetiredRunCandidates,
  RETENTION_AGE
} from './settled-run-retention'
import { retireSettledRun, type RunPartyLiveness } from './settled-run-retirement'

const MINUTE = 60_000
const PRUNE_INTERVAL_MS = 60 * MINUTE
// Liveness is in memory, so panes need time to reconnect after a restart before a Run reads as abandoned.
const FIRST_RETIREMENT_DELAY_MS = 10 * MINUTE
// Runs examined per page, kept or not.
const RUNS_PER_PAGE = 64
const EXPIRED_ROWS_PER_STEP = 256
// Bound each minute's reclaim of free pages, as the chat journal does.
const RECLAIM_PAGES_PER_PASS = 1024
const RECLAIM_PAGES_PER_STEP = 16

export type OrchestrationDbMaintenanceOptions = {
  /** Read before every retirement pass; false keeps all history but still reclaims free pages. */
  retirementEnabled?: () => boolean
  /** How long after start before the first retirement pass. */
  firstRetirementDelayMs?: number
  /** Runs kept however long they have been settled, such as a workstream liaison's, which has no workstream id. */
  isRetainedRun?: (runId: string) => boolean
}

/**
 * Retires settled history from the orchestration database every hour and returns free pages of an
 * incremental file, at a tenth of the thread. Runs a workstream or its liaison owns, and Runs
 * with a live coordinator, are never retired. No Run is retired in the first ten minutes after start, and the
 * first pass over a database with no recorded pass keeps a week of history instead of a day.
 */
export class OrchestrationDbMaintenance {
  private readonly stopped = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private work = 0
  // This session's last prune, kept even when persisting it fails, so a failed write doesn't rescan every minute.
  private prunedAt = Number.NEGATIVE_INFINITY
  private startedAt = Number.POSITIVE_INFINITY

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly runPartyLiveness: RunPartyLiveness,
    private readonly options: OrchestrationDbMaintenanceOptions = {}
  ) {}

  start(): void {
    this.startedAt = Date.now()
    this.arm()
  }

  stop(): void {
    this.stopped.abort()
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Runs one retirement pass now, ignoring the hourly schedule; for tests and diagnostics. */
  async runNow(): Promise<boolean> {
    return this.prune()
  }

  private arm(): void {
    if (this.stopped.signal.aborted) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.pass()
        .catch((error) => {
          if (!this.stopped.signal.aborted) {
            console.warn('[orchestration] database maintenance failed', error)
          }
        })
        .finally(() => this.arm())
    }, MINUTE)
    this.timer.unref()
  }

  private async pass(): Promise<void> {
    if (this.retirementIsDue() && !(await this.prune())) {
      return
    }
    // Only incremental files can return pages; others reuse them as they are freed.
    if (Number(this.orchestrationDb.db.pragma('auto_vacuum', { simple: true })) !== 2) {
      return
    }
    for (let page = 0; page < RECLAIM_PAGES_PER_PASS; page += RECLAIM_PAGES_PER_STEP) {
      if (!(await this.slice(() => this.reclaimFreePages()))) {
        return
      }
    }
  }

  /** True while free pages remain. */
  private reclaimFreePages(): boolean {
    const { db } = this.orchestrationDb
    if (db.isTransaction) {
      return false
    }
    const free = Number(db.pragma('freelist_count', { simple: true }))
    if (free > 0) {
      db.exec(`PRAGMA incremental_vacuum(${RECLAIM_PAGES_PER_STEP})`)
    }
    return free > RECLAIM_PAGES_PER_STEP
  }

  /** False when stopped mid-way. */
  private async prune(): Promise<boolean> {
    try {
      if (!(await this.retireSettledRuns())) {
        return false
      }
    } catch (error) {
      // Recorded anyway, so a lasting failure is retried hourly, not every minute.
      console.warn('[orchestration] settled Run retention failed', error)
    }
    if (this.stopped.signal.aborted) {
      return false
    }
    this.prunedAt = Date.now()
    // Persisted so a restart does not rescan before the interval.
    this.recordPrune()
    return true
  }

  /** False when stopped mid-way. */
  private async retireSettledRuns(): Promise<boolean> {
    const db = this.orchestrationDb
    const retentionAge =
      this.lastRecordedPrune() === null ? FIRST_PASS_RETENTION_AGE : RETENTION_AGE
    for (let after: string | null = ''; after !== null;) {
      const from: string = after
      const page = await this.slice(() =>
        listRetiredRunCandidates(db, from, RUNS_PER_PAGE, retentionAge)
      )
      if (!page) {
        return false
      }
      for (const runId of page.candidates) {
        if (this.options.isRetainedRun?.(runId)) {
          continue
        }
        const steps = retireSettledRun(db, runId, this.runPartyLiveness, retentionAge)
        for (let done = false; !done;) {
          const step = await this.slice(() => {
            try {
              return steps.next().done === true
            } catch (error) {
              // One Run that cannot go must not hold back the others; the next pass retries it.
              console.warn('[orchestration] settled Run retention failed', { runId, error })
              return true
            }
          })
          if (step === undefined) {
            try {
              // Stopped mid-Run: closing the steps ends the Run's write watch.
              steps.return(false)
            } catch {
              // A database closed since took its watch with it.
            }
            return false
          }
          done = step
        }
      }
      after = page.next
    }
    for (let sweep = 0; sweep < EXPIRED_ROW_SWEEPS; sweep++) {
      for (let after: number | null = 0; after !== null;) {
        const from: number = after
        const next = await this.slice(() =>
          deleteExpiredOrchestrationRows(db, sweep, from, EXPIRED_ROWS_PER_STEP, retentionAge)
        )
        if (next === undefined) {
          return false
        }
        after = next
      }
    }
    return true
  }

  private retirementIsDue(): boolean {
    const delay = this.options.firstRetirementDelayMs ?? FIRST_RETIREMENT_DELAY_MS
    if (Date.now() - this.startedAt < delay || this.options.retirementEnabled?.() === false) {
      return false
    }
    if (Date.now() - this.prunedAt < PRUNE_INTERVAL_MS) {
      return false
    }
    const prunedAt = this.lastRecordedPrune()
    return prunedAt === null || Date.now() - prunedAt >= PRUNE_INTERVAL_MS
  }

  private lastRecordedPrune(): number | null {
    const row = this.orchestrationDb.db
      .prepare('SELECT pruned_at FROM orchestration_maintenance WHERE id = 1')
      .get()
    return row ? Number(row.pruned_at) : null
  }

  private recordPrune(): void {
    this.orchestrationDb.db
      .prepare(
        `INSERT INTO orchestration_maintenance (id, pruned_at) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET pruned_at = excluded.pruned_at`
      )
      .run(Date.now())
  }

  /** Runs one bounded step, then rests nine times its work once 25 ms accumulates. */
  private async slice<T>(step: () => T): Promise<T | undefined> {
    await setImmediate()
    if (this.stopped.signal.aborted) {
      return undefined
    }
    const started = performance.now()
    const result = step()
    this.work += performance.now() - started
    if (this.work >= 25) {
      try {
        await delay(this.work * 9, undefined, { signal: this.stopped.signal, ref: false })
      } catch {
        return undefined
      }
      this.work = 0
    }
    return result
  }
}
