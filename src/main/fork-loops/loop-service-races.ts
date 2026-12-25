import type { LoopRaceSummary } from '../../shared/fork-loops/loop-race'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopAgentPane } from './loop-adaptive-columns'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { StoredLoop } from './loop-database'
import { assertRaceLetsEdit, assertRaceLetsResume } from './loop-race-gates'
import type { LoopRaces } from './loop-races'
import type { LoopStore } from './loop-store'

type StoppedLoopRecords = {
  store: Pick<LoopStore, 'updateLoop'>
  driverDeps: { ledger?: Pick<LoopBudgetLedger, 'atomically' | 'close'> }
}

/** What a loop's races ask of the service that owns the loop. */
export class LoopServiceRaces {
  private readonly recovering = new Set<Promise<void>>()
  private isClosing = false

  constructor(private readonly races: LoopRaces | undefined) {}

  panesOf(loopId: string): readonly LoopAgentPane[] {
    return this.races?.panesOf(loopId) ?? []
  }

  /** Finishes what an earlier process left behind, once `ready` says that the loops' files are settled. */
  start(loopIds: readonly string[], ready: Promise<void>): void {
    if (this.races) {
      this.track(
        ready.then(async () => {
          for (const loopId of loopIds) {
            await this.recover(loopId)
          }
        })
      )
    }
  }

  /** Whether the loop ever raced, so a resume has to wait for `settled`. */
  mustSettle(loopId: string): boolean {
    return this.races?.hasRaced(loopId) ?? false
  }

  /** Call before a loop runs again; it must never work beside an agent that a race left behind. */
  async settled(loopId: string): Promise<void> {
    await this.races?.recover(loopId)
  }

  assertMayResume(loopId: string): void {
    assertRaceLetsResume(this.races?.openRace(loopId) ?? null)
  }

  assertMayEdit({ id, config }: StoredLoop, after: LoopConfig): void {
    assertRaceLetsEdit(this.races?.openRace(id) ?? null, config, after)
  }

  /** Stops a paused loop and its race together, so an exit part-way leaves none it could still run. */
  stopPaused(loopId: string, { store, driverDeps: { ledger } }: StoppedLoopRecords): void {
    const stop = (): void => {
      this.races?.cancelIdle(loopId)
      store.updateLoop(loopId, {
        state: 'stopped',
        pauseReason: null,
        pauseDetail: null,
        nextIterationAt: null
      })
      ledger?.close(loopId)
    }
    if (ledger) {
      ledger.atomically(stop)
    } else {
      stop()
    }
  }

  /** Ends a race that the loop can't take up any more and clears up after it, in the background. */
  ended(loopId: string): void {
    const { races } = this
    if (!races?.hasRaced(loopId)) {
      return
    }
    try {
      races.cancelIdle(loopId, RACE_REASONS['loop-ended'])
    } catch (error) {
      console.warn(`[loops] could not end the race of loop ${loopId}:`, error)
    }
    this.track(this.recover(loopId))
  }

  /** Whether a race still waits for the loop; a pause puts one down that it didn't take up. */
  isWaiting(loopId: string): boolean {
    return (this.races?.nextToRun(loopId) ?? null) !== null
  }

  summary({ id }: StoredLoop): LoopRaceSummary | undefined {
    try {
      return this.races?.summary(id)
    } catch (error) {
      console.warn(`[loops] could not read the races of loop ${id}:`, error)
      return undefined
    }
  }

  /** Starts nothing more, and resolves once what runs in the background needs the database no more. */
  async close(): Promise<void> {
    this.isClosing = true
    await Promise.all(this.recovering)
  }

  private track(work: Promise<void>): void {
    this.recovering.add(work)
    void work.finally(() => this.recovering.delete(work))
  }

  /** Never rejects: whatever fails here is tried again when the loop is resumed. */
  private async recover(loopId: string): Promise<void> {
    if (this.isClosing) {
      return
    }
    try {
      await this.races?.recover(loopId)
    } catch (error) {
      console.warn(`[loops] could not finish a race of loop ${loopId}:`, error)
    }
  }
}
