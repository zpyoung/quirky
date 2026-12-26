import { randomUUID } from 'node:crypto'
import {
  hasSavedResults,
  isRaceOpen,
  isRaceWaiting,
  mayRunAgent,
  type LoopRaceSummary,
  type LoopRaceView,
  type RaceBinding
} from '../../shared/fork-loops/loop-race'
import { LoopRaceConfigSchema, type LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import { errorMessage } from './loop-agent-session'
import type { LoopCheckpoints } from './loop-checkpoints'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopRaceWorkerSession } from './loop-driver-types'
import {
  RaceResultApplier,
  type RaceApplicationDeps,
  type RaceChoice
} from './loop-race-application'
import type { StoredRace } from './loop-race-records'
import { RaceRecovery } from './loop-race-recovery'
import { RaceRun, type RaceControl, type RaceRunnerDeps } from './loop-race-runner'
import { RaceRefusedError, raceRefusalFor, type RaceRequest } from './loop-race-start'
import { LoopRaceMovedOnError } from './loop-race-store'
import { contentsKey, contentsNow } from './loop-race-tree'
import { raceView } from './loop-race-view'
import { isEnded } from './loop-store'

const MINUTE_MS = 60_000

export type LoopRacesDeps = Omit<RaceRunnerDeps, 'applier' | 'checkpoints' | 'checkpointStore'> &
  Pick<RaceApplicationDeps, 'restores'> & {
    checkpoints: Pick<LoopCheckpoints, 'recordRaceFiles' | 'referenceTo' | 'releaseUnwanted'>
    checkpointStore: RaceRunnerDeps['checkpointStore'] & RaceApplicationDeps['checkpointStore']
  }

/** Why a loop was paused before someone asked for a race, so it can go back to that. */
export type RacePausedFor = Pick<StoredLoop, 'pauseReason' | 'pauseDetail'>

/** Everything the host does with races: start, drive, answer, recover and show them. */
export class LoopRaces {
  private readonly driven = new Set<string>()
  /** Asked for or resumed here and not driven yet, so nothing of theirs was left behind. */
  private readonly ready = new Set<string>()
  /** Ends the run of a driven race and resolves once its agents and worktrees are settled. */
  private readonly cancels = new Map<string, () => Promise<void>>()
  private readonly paused = new Map<string, RacePausedFor>()
  /** By loop: what it goes back to, because its race was taken back before it could start. */
  private readonly goesBackTo = new Map<string, RacePausedFor>()
  private readonly recovering = new Map<string, Promise<void>>()
  private readonly applier: RaceResultApplier
  private readonly recovery: RaceRecovery

  constructor(private readonly deps: LoopRacesDeps) {
    this.applier = new RaceResultApplier(deps)
    this.recovery = new RaceRecovery({ ...deps, applier: this.applier })
  }

  /** Stores a request, or refuses it before anything is created or held. */
  async request(
    loopId: string,
    request: Omit<RaceRequest, 'raceId'> & {
      waves?: LoopRaceConfig['waves']
      paused?: RacePausedFor
    }
  ): Promise<StoredRace> {
    const { waves, paused, ...asked } = request
    const loop = this.loop(loopId)
    const first = asked.compareWith === null ? null : this.deps.store.get(asked.compareWith)
    const base = first?.loopId === loopId ? first.config : loop.config.race
    const changed = LoopRaceConfigSchema.safeParse({ ...base, ...(waves && { waves }) })
    if (base && !changed.success) {
      throw new RaceRefusedError({ code: 'comparison-waves', detail: null })
    }
    const config = base && changed.data
    const raceId = randomUUID()
    const refusal = await raceRefusalFor(this.deps, loop, config, { ...asked, raceId })
    if (refusal || !config) {
      throw new RaceRefusedError(refusal ?? { code: 'not-set-up', detail: null })
    }
    const race = this.deps.store.atomically(() => {
      // the facts took a while to gather, and the loop may have ended or changed since
      const { state, revisions } = this.loop(loopId)
      if (isEnded(state)) {
        throw new RaceRefusedError({ code: 'loop-ended', detail: null })
      }
      if (!structuralValuesEqual(revisions, loop.revisions)) {
        throw new RaceRefusedError({ code: 'stale-revision', detail: null })
      }
      return this.deps.store.create(loopId, {
        id: raceId,
        config,
        purpose: asked.purpose,
        trigger: asked.trigger,
        compareWith: asked.compareWith
      })
    })
    this.awaitDriver(race, paused)
    this.deps.changed(loopId)
    return race
  }

  /** Whether the settings allow another race when the loop stalls. */
  mayRaceOnStall(loopId: string): boolean {
    const { race } = this.loop(loopId).config
    const earlier = this.deps.store.list(loopId).filter(({ purpose }) => purpose === 'apply')
    return race?.onStall === true && earlier.length < race.maxRaces
  }

  /**
   * Starts a race for a loop whose own measurements show that it stalled. Null when its settings
   * allow no more, when it can't race now, or when the last race came to nothing from these files.
   */
  async raceOnStall(loopId: string): Promise<StoredRace | null> {
    const { store, tools } = this.deps
    const { config, worktreeId } = this.loop(loopId)
    if (!this.mayRaceOnStall(loopId)) {
      return null
    }
    const last = store.list(loopId).findLast(({ purpose }) => purpose === 'apply')
    if (last?.start && last.state !== 'applied') {
      const { workspace } = await this.deps.targets(worktreeId)
      const now = await contentsNow(workspace, tools, config.checkpoints?.outputs ?? [])
      if (!now || contentsKey(now) === contentsKey(last.start.contents)) {
        return null
      }
    }
    return this.request(loopId, {
      purpose: 'apply',
      trigger: 'stall',
      compareWith: null,
      seen: null
    }).catch((error: unknown) => {
      if (error instanceof RaceRefusedError) {
        return null
      }
      throw error
    })
  }

  /**
   * Drives a race until it ends or needs a person. However this returns or throws, no agent of the
   * race runs any more unless a worker says so, and no worktree is left without a reason.
   */
  async run(raceId: string, control: RaceControl): Promise<StoredRace> {
    return this.exclusively(raceId, async () => {
      this.ready.delete(raceId)
      const cancel = new AbortController()
      const running = this.drive(raceId, {
        ...control,
        signal: AbortSignal.any([control.signal, cancel.signal]),
        isOver: () => cancel.signal.aborted || control.isOver()
      })
      this.cancels.set(raceId, async () => {
        cancel.abort()
        await running.catch(() => undefined)
      })
      try {
        return await running
      } finally {
        this.cancels.delete(raceId)
        this.paused.delete(raceId)
      }
    })
  }

  private async drive(raceId: string, control: RaceControl): Promise<StoredRace> {
    const { store } = this.deps
    const { loopId } = store.require(raceId)
    let failure: { error: unknown } | null = null
    try {
      await new RaceRun({ ...this.deps, applier: this.applier }, raceId, control).run()
    } catch (error) {
      failure = error instanceof LoopRaceMovedOnError ? null : { error }
    }
    const isOver = control.signal.aborted && control.isOver()
    if (isOver || failure || !isRaceWaiting(store.require(raceId))) {
      const hasWorkers = store.workers(raceId).length > 0
      await this.recovery.settle(this.loop(loopId), raceId, {
        end: isOver ? 'cancelled' : failure && !hasWorkers ? 'failed' : null,
        reason: isOver
          ? RACE_REASONS.stopped
          : failure
            ? `The race broke off: ${errorMessage(failure.error)}`
            : RACE_REASONS.restarted
      })
    }
    await this.tidy(loopId, raceId)
    if (failure) {
      throw failure.error
    }
    return store.require(raceId)
  }

  /** Finishes what an earlier process left behind. Call before the loop may run again. */
  async recover(loopId: string): Promise<void> {
    const { store } = this.deps
    for (const { id } of store.list(loopId)) {
      // whoever began that may not have seen that the loop has ended since
      while (this.recovering.has(id)) {
        await this.recovering.get(id)
      }
      const race = store.require(id)
      const isReady = this.ready.has(id) && isRaceOpen(race)
      const isTidy = store
        .workspaces(id)
        .every(({ state }) => state === 'removed' || state === 'kept')
      const isAtRest = isTidy && !isRaceOpen(race) && !this.recovery.hasLeftBehind(id)
      if (this.driven.has(id) || isReady || isAtRest) {
        continue
      }
      const recovery = this.exclusively(id, async () => {
        const loop = this.loop(loopId)
        const isOver = isEnded(loop.state)
        await this.recovery.endLeftBehind(id)
        await this.recovery.settle(loop, id, {
          end: isOver ? 'cancelled' : null,
          reason: isOver ? RACE_REASONS['loop-ended'] : RACE_REASONS.restarted
        })
        await this.tidy(loopId, id)
      })
      this.recovering.set(id, recovery)
      try {
        await recovery
      } finally {
        this.recovering.delete(id)
      }
    }
  }

  /** Applies files of a result that the race left to a person. */
  async apply(raceId: string, revision: number, choice: RaceChoice): Promise<StoredRace> {
    return this.answer(this.unchanged(raceId, revision, isRaceWaiting), (race) =>
      this.applier.applyChosen(race, choice)
    )
  }

  /**
   * Ends a race and leaves the loop's files as they are. Cancelling one that runs stops its agents
   * first, whatever its revision: that moves with every step, so nobody can have seen the last.
   */
  async end(raceId: string, revision: number, how: 'kept' | 'cancelled'): Promise<StoredRace> {
    const cancel = how === 'cancelled' ? this.cancels.get(raceId) : undefined
    if (cancel) {
      await cancel()
      return this.deps.store.require(raceId)
    }
    const reason = how === 'kept' ? RACE_REASONS['kept-by-person'] : RACE_REASONS.stopped
    const race = this.unchanged(raceId, revision, (now) => this.isIdle(now))
    return this.answer(race, async () => {
      this.deps.store.move(race, how, { reason })
      // the loop only ran again for this race, so it must not go on without it
      const before = this.paused.get(raceId)
      if (before) {
        this.goesBackTo.set(race.loopId, before)
      }
      this.ready.delete(raceId)
      this.paused.delete(raceId)
    })
  }

  /** Checks what an interrupted race had already saved. `run` does the rest; no worker starts. */
  checkSaved(raceId: string, revision: number, paused?: RacePausedFor): StoredRace {
    const { store, now } = this.deps
    const race = this.unchanged(raceId, revision, isRaceWaiting)
    if (!hasSavedResults(race.state, race.startMeasured, store.workers(raceId))) {
      throw new LoopStoreError('loop_invalid_transition', 'This race has no saved results to check')
    }
    const checking = store.move(race, 'checking', {
      reason: null,
      deadlineAt: now() + race.config.wallMinutes * MINUTE_MS
    })
    this.awaitDriver(checking, paused)
    return checking
  }

  /**
   * Puts down a race that the loop could not take up after all. One that never started is over; one
   * with saved results can be checked later.
   */
  putDown(loopId: string, reason: string): void {
    this.goesBackTo.delete(loopId)
    const race = this.openRace(loopId)
    if (!race || isRaceWaiting(race) || !this.isIdle(race)) {
      return
    }
    this.ready.delete(race.id)
    this.paused.delete(race.id)
    this.deps.store.move(race, race.state === 'requested' ? 'cancelled' : 'interrupted', { reason })
    this.deps.changed(loopId)
  }

  /** The race that the loop has to drive at its next boundary. */
  nextToRun(loopId: string): StoredRace | null {
    const race = this.openRace(loopId)
    return race && this.ready.has(race.id) && !this.driven.has(race.id) ? race : null
  }

  /** What the loop was paused for when a person asked for the race; null when it ran. */
  pausedFor(raceId: string): RacePausedFor | null {
    return this.paused.get(raceId) ?? null
  }

  /** The pause a loop returns to because its race was taken back, until it pauses or races again. */
  takenBackFrom(loopId: string): RacePausedFor | null {
    return this.goesBackTo.get(loopId) ?? null
  }

  /**
   * Ends a race that waits for a person or for the loop's next boundary, without its cleanup, so a
   * stop or a pause can store it with its own writes. Call `recover` afterwards. A race that is
   * driven ends through its signal instead.
   */
  cancelIdle(loopId: string, reason: string = RACE_REASONS.stopped): boolean {
    const race = this.deps.store.openRace(loopId)
    if (!race || !this.isIdle(race)) {
      return false
    }
    this.deps.store.move(race, 'cancelled', { reason })
    return true
  }

  hasRaced(loopId: string): boolean {
    return this.deps.store.list(loopId).length > 0
  }

  openRace(loopId: string): StoredRace | null {
    return this.deps.store.openRace(loopId)
  }

  /**
   * The operation that checks of the loop's own files belong to: the worker whose result was applied
   * last, until the loop works on those files itself.
   */
  verifies(loopId: string): string | undefined {
    const { store, loops } = this.deps
    const race = store.list(loopId).at(-1)
    const iteration = loops.listIterations(loopId, { limit: 1 }).at(-1)
    if (
      race?.state !== 'applied' ||
      race.endedAt === null ||
      (iteration && iteration.startedAt >= race.endedAt)
    ) {
      return undefined
    }
    return store.workers(race.id).find(({ candidateSeq }) => candidateSeq === race.selected)?.opId
  }

  /** Which agent ran under a hold, for whoever reads its usage later. */
  worker(opId: string): LoopRaceWorkerSession | null {
    const worker = this.deps.store.workerByOp(opId)
    return worker?.ran
      ? {
          agent: worker.ran.agent,
          worktreeId: worker.ran.worktreeId,
          isOver: worker.endedAt !== null && worker.state !== 'unknown-end'
        }
      : null
  }

  /** Panes of workers, ended ones too: a kept worktree may still have its agent. */
  panesOf(loopId: string): (Pick<RaceBinding, 'paneKey' | 'ptyId'> & { raceId: string })[] {
    const { store } = this.deps
    return store
      .list(loopId)
      .flatMap(({ id }) => store.workers(id))
      .flatMap(({ raceId, ran }) =>
        ran ? [{ raceId, paneKey: ran.paneKey, ptyId: ran.ptyId }] : []
      )
  }

  /** The latest race, for every snapshot. Undefined until the loop raced. */
  summary(loopId: string): LoopRaceSummary | undefined {
    const race = this.deps.store.list(loopId).at(-1)
    if (!race) {
      return undefined
    }
    const { id, revision, state, config } = race
    const workers = this.deps.store.workers(id)
    return {
      id,
      revision,
      state,
      workers: {
        total: Math.max(workers.length, config.approaches.length),
        working: workers.filter(mayRunAgent).length
      }
    }
  }

  /** Newest first. */
  views(loopId: string, limit: number): LoopRaceView[] {
    const { store, ledger, now } = this.deps
    const { state } = ledger.read(this.loop(loopId))
    return store
      .list(loopId)
      .slice(-limit)
      .toReversed()
      .map((race) => {
        const first = race.compareWith === null ? null : store.get(race.compareWith)
        return raceView(
          race,
          {
            workers: store.workers(race.id),
            workspaces: store.workspaces(race.id),
            saved: store.savedResults(race)
          },
          first && { race: first, workers: store.workers(first.id) },
          state,
          now()
        )
      })
  }

  private async answer(
    race: StoredRace,
    act: (race: StoredRace) => Promise<void>
  ): Promise<StoredRace> {
    const { id: raceId } = race
    return this.exclusively(raceId, async () => {
      try {
        await act(race)
      } catch (error) {
        const now = this.deps.store.require(raceId)
        if (now.state === 'applying') {
          await this.applier.recover(now, `Nothing was applied: ${errorMessage(error)}`)
        }
        throw error
      } finally {
        this.endWithLoop(raceId)
        await this.tidy(race.loopId, raceId)
      }
      return this.deps.store.require(raceId)
    })
  }

  /** Someone may stop the loop while an answer is at work, and then nobody can answer again. */
  private endWithLoop(raceId: string): void {
    const race = this.deps.store.require(raceId)
    if (isRaceWaiting(race) && isEnded(this.loop(race.loopId).state)) {
      this.deps.store.move(race, 'cancelled', { reason: RACE_REASONS['loop-ended'] })
    }
  }

  private awaitDriver(
    { id, loopId }: Pick<StoredRace, 'id' | 'loopId'>,
    paused: RacePausedFor | undefined
  ): void {
    const before = paused ?? this.goesBackTo.get(loopId)
    this.goesBackTo.delete(loopId)
    this.ready.add(id)
    if (before) {
      this.paused.set(id, before)
    }
  }

  /** Open, with every worker at rest and nobody driving it. */
  private isIdle(race: StoredRace): boolean {
    const isReady = this.ready.has(race.id) && isRaceOpen(race)
    return (isRaceWaiting(race) || isReady) && !this.driven.has(race.id)
  }

  private unchanged(
    raceId: string,
    revision: number,
    isAllowed: (race: StoredRace) => boolean
  ): StoredRace {
    const race = this.deps.store.require(raceId)
    if (!isAllowed(race) || race.revision !== revision || this.driven.has(raceId)) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        'The race has changed since you looked. Check it and try again.'
      )
    }
    return race
  }

  private async tidy(loopId: string, raceId: string): Promise<void> {
    await this.recovery.tidy(this.loop(loopId), raceId)
    if (!isRaceOpen(this.deps.store.require(raceId))) {
      await this.deps.checkpoints.releaseUnwanted(loopId)
    }
    this.deps.changed(loopId)
  }

  private async exclusively<T>(raceId: string, task: () => Promise<T>): Promise<T> {
    if (this.driven.has(raceId)) {
      throw new LoopStoreError('loop_invalid_transition', 'This race is already at work')
    }
    this.driven.add(raceId)
    try {
      return await task()
    } finally {
      this.driven.delete(raceId)
    }
  }

  private loop(loopId: string): StoredLoop {
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
    }
    return loop
  }
}
