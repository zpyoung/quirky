import { isRaceOpen, isRaceWaiting } from '../../shared/fork-loops/loop-race'
import { RACE_WORKER_REASONS, RACE_WORKER_UNSEEN } from '../../shared/fork-loops/loop-race-reasons'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCheckpointStore } from './loop-checkpoint-store'
import type { StoredLoop } from './loop-database'
import type { LoopTargets } from './loop-driver-types'
import type { RaceResultApplier } from './loop-race-application'
import {
  isWorkerOpen,
  type StoredRace,
  type StoredRaceWorker,
  type StoredRaceWorkspace
} from './loop-race-records'
import { RaceWorkerRun, type RaceWorkerDeps } from './loop-race-worker'

export type RaceRecoveryDeps = RaceWorkerDeps & {
  ledger: LoopBudgetLedger
  checkpointStore: Pick<LoopCheckpointStore, 'get'>
  applier: Pick<RaceResultApplier, 'recover'>
  targets(worktreeId: string): Promise<LoopTargets>
}

/**
 * Brings a race that nobody drives any more to rest: every agent ended, every hold given back or
 * left as uncertain, and nothing sent, started or applied a second time.
 */
export class RaceRecovery {
  constructor(private readonly deps: RaceRecoveryDeps) {}

  /** `end` ends the race for good; with null it waits for a person, with its saved results. */
  async settle(
    loop: StoredLoop,
    raceId: string,
    { end, reason }: { end: 'cancelled' | 'failed' | null; reason: string }
  ): Promise<void> {
    const { store, ledger } = this.deps
    if (!isRaceOpen(store.require(raceId))) {
      return
    }
    if (!isRaceWaiting(store.require(raceId))) {
      // `sent` is stored before anything is sent, so a hold of any earlier state goes back whole
      ledger.recover(loop.id)
    }
    for (const worker of store.workers(raceId).filter(isWorkerOpen)) {
      await this.settleWorker(loop, worker, end !== null)
    }
    const race = store.require(raceId)
    if (race.state === 'applying') {
      await this.deps.applier.recover(race, reason)
    }
    const now = store.require(raceId)
    if (end !== null && isRaceOpen(now)) {
      store.move(now, end, { reason })
    } else if (isRaceOpen(now) && !isRaceWaiting(now)) {
      store.move(now, 'interrupted', { reason })
    }
  }

  /** Whether an agent of the race may still run because nobody saw it stop. */
  hasLeftBehind(raceId: string): boolean {
    return this.deps.store.workers(raceId).some(({ state }) => state === 'unknown-end')
  }

  /**
   * Tries once more to end the agents that nobody saw stop, which could go on spending. Their files
   * stay unused and their worktrees stay where they are.
   */
  async endLeftBehind(raceId: string): Promise<void> {
    const { store, sessions } = this.deps
    for (const worker of store.workers(raceId)) {
      const { ran, state } = worker
      if (
        state === 'unknown-end' &&
        ran &&
        (await sessions.endLeftBehind(ran).catch(() => false))
      ) {
        store.moveWorker(worker, 'failed', { reason: RACE_WORKER_REASONS['ended-later'] })
      }
    }
  }

  private async settleWorker(
    loop: StoredLoop,
    worker: StoredRaceWorker,
    isOver: boolean
  ): Promise<void> {
    const { store, workspaces, now } = this.deps
    const endedAt = now()
    const row = store
      .workspaces(worker.raceId)
      .findLast(({ use, lane }) => use === 'worker' && lane === worker.lane)
    switch (worker.state) {
      case 'reserved':
      case 'creating':
      case 'launching': {
        store.moveWorker(worker, 'cancelled', {
          reason: RACE_WORKER_REASONS['race-ended'],
          endedAt
        })
        if (worker.state === 'launching' && row && !(await this.isClosed(row, worker))) {
          workspaces.keep(row.marker, RACE_WORKER_UNSEEN)
        }
        return
      }
      case 'sent':
      case 'stopping': {
        const isGone = row !== undefined && (await this.isClosed(row, worker))
        store.moveWorker(worker, isGone ? 'failed' : 'unknown-end', {
          reason: isGone ? RACE_WORKER_REASONS['quirky-stopped'] : RACE_WORKER_UNSEEN,
          endedAt
        })
        if (row) {
          workspaces.keep(
            row.marker,
            isGone
              ? 'its files were not saved, because Quirky stopped while it worked'
              : RACE_WORKER_UNSEEN
          )
        }
        return
      }
      default:
        if (isOver || !(await this.submit(loop, worker, row))) {
          store.moveWorker(worker, 'cancelled', { reason: RACE_WORKER_REASONS['race-ended'] })
        }
    }
  }

  private async isClosed(
    { worktreeId }: StoredRaceWorkspace,
    { ran }: StoredRaceWorker
  ): Promise<boolean> {
    return worktreeId === null
      ? true
      : this.deps.sessions.closeIn(worktreeId, ran).catch(() => false)
  }

  /** Saves the files of a worker whose agent was already seen to stop. False without its worktree. */
  private async submit(
    loop: StoredLoop,
    worker: StoredRaceWorker,
    row: StoredRaceWorkspace | undefined
  ): Promise<boolean> {
    const race: StoredRace = this.deps.store.require(worker.raceId)
    const { start } = race
    const origin = start && this.deps.checkpointStore.get(loop.id, start.checkpoint)
    if (!row?.worktreeId || !start || !origin || worker.parentSeq === null) {
      return false
    }
    const targets = await this.deps.targets(row.worktreeId).catch(() => null)
    if (!targets) {
      return false
    }
    await new RaceWorkerRun(
      this.deps,
      {
        loop,
        race,
        start,
        origin,
        // only a worktree is made from the parent's files, and this one has its own already
        parent: { seq: worker.parentSeq, outputs: null, contents: start.contents },
        signal: new AbortController().signal,
        onAsking: () => undefined,
        isPausing: () => false
      },
      worker
    ).submit({ marker: row.marker, targets })
    return true
  }

  /** Removes the worktrees of a race that nobody needs, and says why the others stay. */
  async tidy(loop: StoredLoop, raceId: string): Promise<void> {
    const { store, workspaces } = this.deps
    const workers = new Map(store.workers(raceId).map((worker) => [worker.lane, worker]))
    for (const row of store.workspaces(raceId)) {
      const worker = row.use === 'worker' && row.lane !== null ? workers.get(row.lane) : undefined
      if (row.state === 'removed' || row.state === 'kept') {
        continue
      }
      if (worker?.state === 'unknown-end') {
        workspaces.keep(row.marker, RACE_WORKER_UNSEEN)
      } else if (worker?.state === 'failed' && worker.ran !== null) {
        workspaces.keep(row.marker, worker.reason ?? 'its files were not saved')
      } else {
        await workspaces.close(loop, row, worker?.contents ?? null)
      }
    }
  }
}
