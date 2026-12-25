import {
  countsMeasurement,
  distinctResults,
  nextWaveParent
} from '../../shared/fork-loops/loop-race-results'
import { raceBudgetProblem, raceRefusalText } from '../../shared/fork-loops/loop-race-eligibility'
import { RACE_REASONS, RACE_WORKER_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { protectedPathHits } from '../../shared/fork-loops/loop-progress'
import type { RaceMeasurement } from '../../shared/fork-loops/loop-race'
import type { ResultCheckpoint } from '../../shared/fork-loops/loop-result-comparison'
import type { LoopArtifactStore } from './loop-artifact-store'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCallMeter, LoopCallRound } from './loop-call-meter'
import { savedFilesOf } from './loop-checkpoint-files'
import type { LoopCheckpointStore, StoredCheckpoint } from './loop-checkpoint-store'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopEvidenceTools } from './loop-driver-types'
import { measureRaceContents } from './loop-race-check'
import { judgeRace, keptReason, unknownsOf } from './loop-race-judgement'
import type { RaceStart, StoredRace, StoredRaceWorker } from './loop-race-records'
import type { RaceResultApplier } from './loop-race-application'
import {
  freezeRaceStart,
  RACE_BRANCH_EFFECT,
  RaceRefusedError,
  type RaceSource,
  type RaceStartDeps
} from './loop-race-start'
import { branchesOf, contentsKey } from './loop-race-tree'
import { RaceWorkerRun, type RaceParent, type RaceWorkerDeps } from './loop-race-worker'
import { endingAfter, type OpenedRaceWorkspace, type RaceWorkspaces } from './loop-race-workspaces'

const MINUTE_MS = 60_000

/** How whoever drives the loop steers a race it runs. */
export type RaceControl = {
  /** What the loop would work on next. */
  source: RaceSource
  /** Ends everything at once: a stop, a cancel, or the app closing. */
  signal: AbortSignal
  /** Work that runs may end and be checked, but nothing new starts and nothing is applied. */
  isPausing(): boolean
  /**
   * A worker's agent asks a person something, or no longer does. `asks` names a new question's
   * worker; `isHeldUp` says that every worker still at it waits for an answer.
   */
  onAsking?(questions: { asks: number | null; isHeldUp: boolean }): void
  /** Whether the abort ends the race for good, instead of leaving it for the next start. */
  isOver(): boolean
}

export type RaceRunnerDeps = Omit<RaceStartDeps, 'ledger' | 'tools' | 'checkpointStore'> &
  RaceWorkerDeps & {
    ledger: LoopBudgetLedger
    tools: LoopEvidenceTools
    checkpointStore: Pick<LoopCheckpointStore, 'get' | 'listEffects' | 'addEffect' | 'listRestores'>
    artifacts: LoopArtifactStore
    workspaces: RaceWorkspaces
    applier: RaceResultApplier
    meterFor?(round: LoopCallRound): LoopCallMeter
    changed(loopId: string): void
  }

/** One run of a race, from whatever its row says to an answer, or to where a person is needed. */
export class RaceRun {
  private readonly failing = new AbortController()
  private readonly signal: AbortSignal

  constructor(
    private readonly deps: RaceRunnerDeps,
    private readonly raceId: string,
    private readonly control: RaceControl
  ) {
    this.signal = AbortSignal.any([control.signal, this.failing.signal])
  }

  async run(): Promise<void> {
    while (!this.signal.aborted) {
      const race = this.race()
      const next = this.phaseOf(race)
      if (!next) {
        return
      }
      try {
        await next()
      } catch (error) {
        if (!(error instanceof RaceRefusedError)) {
          throw error
        }
        this.deps.store.move(this.race(), 'failed', { reason: error.message })
      } finally {
        this.deps.changed(race.loopId)
      }
    }
  }

  private phaseOf(race: StoredRace): (() => Promise<unknown>) | null {
    switch (race.state) {
      case 'requested':
        return () => freezeRaceStart(this.deps, this.loop(), race, this.control.source)
      case 'calibrating':
        return () => this.calibrate(race)
      case 'running':
        return () => this.runWave(race)
      case 'checking':
        return () => this.checkWave(race)
      case 'selected':
        return () => this.deps.applier.applySelected(race, this.control)
      default:
        return null
    }
  }

  /** Measures the start where the results will be measured, then holds every worker or none. */
  private async calibrate(race: StoredRace): Promise<void> {
    const { store, ledger, now } = this.deps
    const start = this.startOf(race)
    const loop = this.loop()
    const outcome = await this.measure(race, {
      lane: null,
      contents: start.contents,
      checkpoint: this.checkpoint(start.checkpoint),
      round: { loopId: loop.id, reason: 'baseline' },
      deadlineAt: now() + race.config.workerMinutes * MINUTE_MS,
      stored: (measured, { setup }) => {
        const measurable = { ...start, setup }
        const unknown = unknownsOf(measurable, measured)
        if (unknown.length > 0) {
          throw new RaceRefusedError({ code: 'start-unmeasurable', detail: unknown.join('; ') })
        }
        store.move(race, 'calibrating', { start: measurable, startMeasured: measured })
      }
    })
    if (outcome === 'aborted') {
      return
    }
    if (outcome !== 'measured') {
      throw new RaceRefusedError({ code: 'start-unmeasurable', detail: outcome.failed })
    }
    if (this.control.isPausing()) {
      store.move(this.race(), 'cancelled', {
        reason: RACE_REASONS['loop-paused']
      })
      return
    }
    ledger.atomically(() => {
      const { config } = race
      const reserved = ledger.reserveRace(loop.id, { raceId: race.id, race: config })
      const problem = reserved.ok ? null : raceBudgetProblem(reserved.refusal)
      if (!reserved.ok) {
        store.move(this.race(), 'failed', { reason: problem && raceRefusalText(problem) })
        return
      }
      const perWave = config.approaches.length / config.waves
      store.addWorkers(
        race.id,
        config.approaches.map((asked, index) => ({
          lane: index + 1,
          wave: Math.floor(index / perWave) + 1,
          opId: reserved.opIds[index] ?? '',
          asked
        }))
      )
      store.move(this.race(), 'running', { deadlineAt: now() + config.wallMinutes * MINUTE_MS })
    })
  }

  private async runWave(race: StoredRace): Promise<void> {
    const { store } = this.deps
    const loop = this.loop()
    const start = this.startOf(race)
    const { workspace } = await this.deps.targets(loop.worktreeId)
    const before = await branchesOf(workspace.workspacePath)
    const workers = store
      .workers(race.id)
      .filter(({ wave, state }) => wave === race.wave && state === 'reserved')
    // all of them first, so nothing that fails here leaves another one already running
    const origin = this.checkpoint(start.checkpoint)
    const working = new Set(workers.map(({ lane }) => lane))
    const asking = new Set<number>()
    const tellOfQuestions = (asks: number | null): void => {
      const isHeldUp = asking.size > 0 && asking.size === working.size
      store.touch(race.id)
      this.control.onAsking?.({ asks, isHeldUp })
      this.deps.changed(race.loopId)
    }
    const runs = workers.map(
      (worker) =>
        new RaceWorkerRun(
          this.deps,
          {
            loop,
            race,
            start,
            origin,
            parent: this.parentOf(race, worker.parentSeq ?? start.checkpoint),
            signal: this.signal,
            isPausing: () => this.control.isPausing(),
            onAsking: (isAsking) => {
              asking[isAsking ? 'add' : 'delete'](worker.lane)
              tellOfQuestions(isAsking ? worker.lane : null)
            }
          },
          worker
        )
    )
    const ended = await Promise.allSettled(
      runs.map((run, index) =>
        run
          .run()
          .catch((error: unknown) => {
            // the host itself failed, so the others can't be trusted to be stored either
            this.failing.abort()
            throw error
          })
          .finally(() => {
            const lane = workers[index]?.lane ?? 0
            working.delete(lane)
            if (asking.delete(lane) || asking.size > 0) {
              tellOfQuestions(null)
            }
          })
      )
    )
    const failure = ended.find((result) => result.status === 'rejected')
    if (failure) {
      throw failure.reason
    }
    await this.fileBranchChanges(race, workspace.workspacePath, before)
    if (!this.signal.aborted) {
      store.move(this.race(), 'checking')
    }
  }

  /** Workers share the repository, so a branch that moved is told, whoever moved it. */
  private async fileBranchChanges(
    race: StoredRace,
    root: string,
    before: ReadonlyMap<string, string>
  ): Promise<void> {
    const after = await branchesOf(root)
    const own = this.deps.store.workspaces(race.id).map(({ marker }) => marker.slice(-8))
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (name) => before.get(name) !== after.get(name) && !own.some((suffix) => name.endsWith(suffix))
    )
    if (changed.length > 0) {
      this.deps.checkpointStore.addEffect(race.loopId, {
        kind: 'reported',
        description: `${RACE_BRANCH_EFFECT}${changed.sort().join(', ')}`,
        iteration: null
      })
    }
  }

  /** Checks each distinct result alone, then goes on with the best one or chooses. */
  private async checkWave(race: StoredRace): Promise<void> {
    const { store, now } = this.deps
    this.tellApart(race)
    for (const worker of store.workers(race.id)) {
      if (worker.state === 'submitted') {
        await this.checkWorker(race, worker)
      }
      if (this.signal.aborted) {
        return
      }
      this.deps.changed(race.loopId)
    }
    const start = this.startOf(race)
    const workers = store.workers(race.id)
    const { startMeasured } = race
    if (!startMeasured) {
      throw new Error(`race ${race.id} never measured its start`)
    }
    const report = judgeRace(start, startMeasured, workers, await this.filesOf(workers))
    const next = workers.filter(({ wave, state }) => wave === race.wave + 1 && state === 'reserved')
    if (next.length > 0 && !this.control.isPausing() && now() < (race.deadlineAt ?? 0)) {
      const current = workers.find(({ wave }) => wave === race.wave)?.parentSeq ?? start.checkpoint
      const picked = report.kind === 'selected' ? report.picked : null
      const parentSeq = nextWaveParent(
        current,
        picked,
        workers.flatMap(({ candidateSeq }) =>
          candidateSeq === null
            ? []
            : [
                {
                  candidate: candidateSeq,
                  selectable: report.standings[candidateSeq]?.selectable ?? false
                }
              ]
        )
      )
      store.atomically(() => {
        next.forEach((worker) => store.moveWorker(worker, 'reserved', { parentSeq }))
        store.move(race, 'running', { wave: race.wave + 1 })
      })
      return
    }
    this.deps.ledger.atomically(() => {
      this.cancelUnsent(race, RACE_WORKER_REASONS['race-ended'])
      const selected = report.picked
      const unchecked = workers.filter(({ state }) => state === 'submitted')
      const mayBeCheckedLater = report.kind === 'kept' && unchecked.length > 0
      if (!mayBeCheckedLater) {
        for (const worker of unchecked) {
          store.moveWorker(worker, 'unverified', {
            reason: RACE_WORKER_REASONS['race-out-of-time']
          })
        }
      }
      if (workers.every(({ ran }) => ran === null)) {
        const isPaused = workers.some(({ reason }) => reason === RACE_WORKER_REASONS['loop-paused'])
        store.move(race, isPaused ? 'cancelled' : 'failed', {
          reason: RACE_REASONS[isPaused ? 'loop-paused' : 'none-started'],
          report
        })
      } else if (mayBeCheckedLater) {
        store.move(race, 'interrupted', { reason: RACE_REASONS['out-of-time'] })
      } else if (race.purpose === 'compare') {
        store.move(race, 'compared', { report, selected })
      } else if (report.kind === 'kept') {
        store.move(race, 'kept', { reason: keptReason(start, startMeasured, workers), report })
      } else if (report.kind === 'choose') {
        store.move(race, 'needs-choice', {
          reason: RACE_REASONS['needs-person'],
          report,
          selected
        })
      } else {
        store.move(race, 'selected', { report, selected })
      }
    })
  }

  /** Finds copies before anything is checked, so a copy costs no check. */
  private tellApart(race: StoredRace): void {
    const { store } = this.deps
    const start = this.startOf(race)
    const workers = store.workers(race.id)
    const kinds = distinctResults(
      contentsKey(start.contents),
      workers.flatMap(({ lane, contents }) =>
        contents ? [{ lane, contents: contentsKey(contents) }] : []
      )
    )
    store.atomically(() => {
      for (const worker of workers) {
        const kind = kinds.get(worker.lane)
        if (worker.state !== 'submitted' || !kind) {
          continue
        }
        if (kind.kind === 'unchanged') {
          store.moveWorker(worker, 'unchanged', { reason: 'it changed no files' })
        } else if (kind.kind === 'duplicate') {
          store.moveWorker(worker, 'duplicate', { duplicateOf: kind.of })
        }
      }
    })
  }

  private async checkWorker(race: StoredRace, worker: StoredRaceWorker): Promise<void> {
    const { store } = this.deps
    const start = this.startOf(race)
    const { contents, candidateSeq } = worker
    if (!contents || candidateSeq === null) {
      throw new Error(`worker ${worker.lane} of race ${race.id} has no saved files`)
    }
    const outcome = await this.measure(race, {
      lane: worker.lane,
      contents,
      checkpoint: this.checkpoint(candidateSeq),
      round: { loopId: race.loopId, reason: 'verify', verifies: worker.opId },
      deadlineAt: race.deadlineAt,
      stored: (measured) => {
        const hits = protectedPathHits(worker.diff?.files ?? [], start.protectedPaths)
        const reason =
          hits.length > 0 ? `it changed protected paths: ${hits.join(', ')}` : worker.reason
        store.atomically(() => {
          if (countsMeasurement(this.race(), store.worker(race.id, worker.lane))) {
            store.moveWorker(worker, 'checked', {
              reason,
              measured: {
                ...measured,
                doubts: [
                  ...measured.doubts,
                  ...(hits.length > 0 ? (['protected-paths'] as const) : [])
                ]
              }
            })
          }
        })
      }
    })
    const isOutOfTime =
      typeof outcome === 'object' && outcome.failed === RACE_WORKER_REASONS['race-out-of-time']
    if (typeof outcome === 'object' && !isOutOfTime) {
      store.moveWorker(worker, 'unverified', { reason: outcome.failed })
    }
  }

  /**
   * Measures saved files in a new worktree that nobody worked in. `stored` runs before that worktree
   * goes, so a crash can't lose a finished measurement.
   */
  private async measure(
    race: StoredRace,
    args: {
      lane: number | null
      contents: RaceStart['contents']
      checkpoint: Pick<StoredCheckpoint, 'outputs'>
      round: LoopCallRound
      deadlineAt: number | null
      stored(measured: RaceMeasurement, workspace: OpenedRaceWorkspace): void
    }
  ): Promise<'measured' | 'aborted' | { failed: string }> {
    const { workspaces, ledger, now, meterFor } = this.deps
    const start = this.startOf(race)
    const loop = this.loop()
    const timeLeft = args.deadlineAt === null ? null : args.deadlineAt - now()
    if (timeLeft !== null && timeLeft <= 0) {
      return { failed: RACE_WORKER_REASONS['race-out-of-time'] }
    }
    const signal = timeLeft === null ? this.signal : endingAfter(timeLeft, this.signal)
    const openedAt = now()
    const opened = await workspaces.open({
      raceId: race.id,
      loop,
      use: 'check',
      lane: args.lane,
      contents: args.contents,
      outputs: args.checkpoint.outputs,
      head: start.head,
      setup: start.setup,
      signal
    })
    ledger.chargeSharedTime(loop.id, now() - openedAt)
    try {
      if (opened.ok) {
        const measured = await measureRaceContents({
          loop,
          raceId: race.id,
          start,
          contents: args.contents,
          targets: opened.workspace.targets,
          tools: this.deps.tools,
          ...(meterFor ? { meter: meterFor(args.round) } : {}),
          signal,
          now
        })
        if (measured) {
          args.stored(measured, opened.workspace)
          return 'measured'
        }
      }
      if (this.signal.aborted) {
        return 'aborted'
      }
      return {
        failed: signal.aborted
          ? RACE_WORKER_REASONS['race-out-of-time']
          : opened.ok
            ? ''
            : opened.reason
      }
    } finally {
      await workspaces.closeMarked(
        loop,
        race.id,
        opened.ok ? opened.workspace.marker : opened.marker
      )
    }
  }

  /** Gives back what is held for workers that never started. */
  private cancelUnsent(race: StoredRace, reason: string): void {
    const { store, ledger, now } = this.deps
    for (const worker of store.workers(race.id)) {
      if (worker.state === 'reserved') {
        ledger.release(race.loopId, worker.opId, 0)
        store.moveWorker(worker, 'cancelled', { reason, endedAt: now() })
      }
    }
  }

  private async filesOf(
    workers: readonly StoredRaceWorker[]
  ): Promise<(seq: number) => ResultCheckpoint['files']> {
    const loop = this.loop()
    const files = new Map<number, ResultCheckpoint['files']>()
    for (const { candidateSeq } of workers) {
      const row =
        candidateSeq === null ? null : this.deps.checkpointStore.get(loop.id, candidateSeq)
      if (row) {
        files.set(row.seq, (await savedFilesOf(this.deps.artifacts, loop, row)).files)
      }
    }
    return (seq) => files.get(seq) ?? 'missing'
  }

  private parentOf(race: StoredRace, seq: number): RaceParent {
    const start = this.startOf(race)
    const worker = this.deps.store.workers(race.id).find(({ candidateSeq }) => candidateSeq === seq)
    const contents = seq === start.checkpoint ? start.contents : worker?.contents
    if (!contents) {
      throw new Error(`race ${race.id} has no saved files ${seq} to start from`)
    }
    return { seq, outputs: this.checkpoint(seq).outputs, contents }
  }

  private checkpoint(seq: number): StoredCheckpoint {
    const row = this.deps.checkpointStore.get(this.loop().id, seq)
    if (!row) {
      throw new LoopStoreError('loop_checkpoint_unavailable', `Checkpoint ${seq} is gone`)
    }
    return row
  }

  private startOf(race: StoredRace): RaceStart {
    if (!race.start) {
      throw new Error(`race ${race.id} has no start`)
    }
    return race.start
  }

  private race(): StoredRace {
    return this.deps.store.require(this.raceId)
  }

  private loop(): StoredLoop {
    const { loopId } = this.race()
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
    }
    return loop
  }
}
