import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { OrchestrationDb } from '../orchestration-db'
import {
  deleteExpiredOrchestrationRows,
  EXPIRED_ROW_SWEEPS,
  listRetiredRunCandidates
} from './settled-run-retention'
import { retireSettledRun, type RunPartyLiveness } from './settled-run-retirement'

const MINUTE = 60_000
const PRUNE_INTERVAL_MS = 60 * MINUTE
// Runs examined per page, kept or not.
const RUNS_PER_PAGE = 64
const EXPIRED_ROWS_PER_STEP = 256
// Bound each minute's reclaim of free pages, as the chat journal does.
const RECLAIM_PAGES_PER_PASS = 1024
const RECLAIM_PAGES_PER_STEP = 16

/**
 * Retires settled history from the orchestration database every hour and returns free pages of an
 * incremental file, at a tenth of the thread. Runs a workstream owns, and Runs with a live
 * coordinator, are never retired.
 */
export class OrchestrationDbMaintenance {
  private readonly stopped = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private work = 0
  // This session's last prune, kept even when persisting it fails, so a failed write doesn't rescan every minute.
  private prunedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly runPartyLiveness: RunPartyLiveness
  ) {}

  start(): void {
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
    if (this.pruneIsDue() && !(await this.prune())) {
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
    for (let after: string | null = ''; after !== null;) {
      const from: string = after
      const page = await this.slice(() => listRetiredRunCandidates(db, from, RUNS_PER_PAGE))
      if (!page) {
        return false
      }
      for (const runId of page.candidates) {
        const steps = retireSettledRun(db, runId, this.runPartyLiveness)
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
          deleteExpiredOrchestrationRows(db, sweep, from, EXPIRED_ROWS_PER_STEP)
        )
        if (next === undefined) {
          return false
        }
        after = next
      }
    }
    return true
  }

  private pruneIsDue(): boolean {
    if (Date.now() - this.prunedAt < PRUNE_INTERVAL_MS) {
      return false
    }
    const row = this.orchestrationDb.db
      .prepare('SELECT pruned_at FROM orchestration_maintenance WHERE id = 1')
      .get()
    return !row || Date.now() - Number(row.pruned_at) >= PRUNE_INTERVAL_MS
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
