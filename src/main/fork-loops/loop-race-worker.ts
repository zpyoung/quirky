import type { RaceBinding, RaceWorkerState } from '../../shared/fork-loops/loop-race'
import { RACE_WORKER_REASONS, RACE_WORKER_UNSEEN } from '../../shared/fork-loops/loop-race-reasons'
import { submissionOf } from '../../shared/fork-loops/loop-race-results'
import { errorMessage, LoopPromptOutcomeUnknownError } from './loop-agent-session'
import { sourceKeyOf } from './loop-attempt-spending'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { StoredCheckpoint } from './loop-checkpoint-store'
import type { LoopCheckpoints } from './loop-checkpoints'
import type { StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopHandoffSources, LoopTargets } from './loop-driver-types'
import { readOutputs } from './loop-output-files'
import { composeWorkerPrompt } from './loop-race-inputs'
import {
  raceScope,
  type RaceContents,
  type RaceStart,
  type StoredRace,
  type StoredRaceWorker
} from './loop-race-records'
import type { RaceSession, RaceSessions } from './loop-race-sessions'
import type { LoopRaceStore } from './loop-race-store'
import {
  changesSinceStart,
  raceContents,
  repositoriesIn,
  treeWithoutQuirkyFiles
} from './loop-race-tree'
import { endingAfter, type OpenedRaceWorkspace, type RaceWorkspaces } from './loop-race-workspaces'
import { observeWithinLimit } from './loop-turn-limit'
import { workspaceInput } from './loop-workspace-input'

const MINUTE_MS = 60_000
const UNUSABLE_REMOTE = 'file:///quirky-race-workers-do-not-push/'

export type RaceWorkerDeps = Pick<LoopHandoffSources, 'readResource'> & {
  store: LoopRaceStore
  ledger: Pick<
    LoopBudgetLedger,
    'atomically' | 'dispatch' | 'release' | 'bindSession' | 'settleWorker'
  >
  sessions: RaceSessions
  workspaces: RaceWorkspaces
  checkpoints: Pick<LoopCheckpoints, 'recordRaceFiles'>
  tools: Pick<LoopEvidenceTools, 'snapshotTree' | 'diffTrees'>
  now(): number
  sleep?(ms: number, signal: AbortSignal): Promise<void>
}

/** The saved files a worker starts from, and the commit they lie on. */
export type RaceParent = Pick<StoredCheckpoint, 'seq' | 'outputs'> & { contents: RaceContents }

type WorkerContext = {
  loop: StoredLoop
  race: StoredRace
  start: RaceStart
  origin: Pick<StoredCheckpoint, 'outputs'>
  parent: RaceParent
  signal: AbortSignal
  /** Told when this worker's agent waits for a person's answer, and when that is over. */
  onAsking(isAsking: boolean): void
  /** The loop pauses: whoever has its prompt may finish, and nobody else begins. */
  isPausing(): boolean
}

/**
 * Sends every push of a worker to an address that can't take one. It stops an accident, not a will.
 * Some agents drop variables named KEY, and git refuses to run with half of `GIT_CONFIG_COUNT`.
 */
function withoutPush(): Record<string, string> {
  return { GIT_CONFIG_PARAMETERS: `'url.${UNUSABLE_REMOTE}.pushInsteadOf='` }
}

/** Runs one worker, from its worktree to its saved files. Each step is stored before it happens. */
export class RaceWorkerRun {
  private readonly startedAt: number
  private session: RaceSession | null = null

  constructor(
    private readonly deps: RaceWorkerDeps,
    private readonly ctx: WorkerContext,
    private worker: StoredRaceWorker
  ) {
    this.startedAt = deps.now()
  }

  /**
   * Never throws for something that only this worker ran into, so the others go on. Whatever it does
   * throw leaves no agent running that could have been stopped.
   */
  async run(): Promise<void> {
    try {
      await this.work()
    } catch (error) {
      await this.session?.stop().catch(() => false)
      throw error
    }
  }

  private async work(): Promise<void> {
    const { loop, race, parent, start, signal } = this.ctx
    const { workspaces } = this.deps
    if (this.ctx.isPausing()) {
      return this.standDown()
    }
    this.move('creating', { startedAt: this.startedAt, parentSeq: parent.seq })
    const opened = await workspaces.open({
      raceId: race.id,
      loop,
      use: 'worker',
      lane: this.worker.lane,
      contents: parent.contents,
      outputs: parent.outputs,
      head: start.head,
      setup: start.setup,
      signal: endingAfter(this.timeLeftMs(), signal)
    })
    if (!opened.ok) {
      const isOverdue = this.timeLeftMs() <= 0
      this.giveUp(
        signal.aborted ? null : isOverdue ? RACE_WORKER_REASONS['no-time-to-start'] : opened.reason
      )
      return workspaces.closeMarked(loop, race.id, opened.marker)
    }
    const { workspace } = opened
    if (this.ctx.isPausing()) {
      this.standDown()
      return workspaces.closeMarked(loop, race.id, workspace.marker)
    }
    // after an abort its files wait, because only whoever aborted knows whether they still count
    if ((await this.takeTurn(workspace)) && !signal.aborted) {
      await this.submit(workspace)
    }
  }

  /** Whether the turn ran and its process is proven gone, so its files can be read. */
  private async takeTurn(workspace: OpenedRaceWorkspace): Promise<boolean> {
    const { loop, race, start, signal } = this.ctx
    const { sessions, ledger, workspaces } = this.deps
    const close = (): Promise<void> => workspaces.closeMarked(loop, race.id, workspace.marker)
    this.move('launching')
    try {
      this.session = await sessions.open({
        loop,
        approach: this.worker.asked,
        worktreeId: workspace.worktreeId,
        title: `${loop.name}: worker ${this.worker.lane}`,
        env: withoutPush(),
        signal: endingAfter(this.timeLeftMs(), signal),
        onAsking: (isAsking) => this.asks(isAsking)
      })
    } catch (error) {
      const isOverdue = this.timeLeftMs() <= 0
      this.giveUp(
        signal.aborted
          ? null
          : isOverdue
            ? RACE_WORKER_REASONS['no-time-to-start']
            : errorMessage(error)
      )
      if (await sessions.closeIn(workspace.worktreeId, null).catch(() => false)) {
        await close()
      } else {
        workspaces.keep(workspace.marker, RACE_WORKER_UNSEEN)
      }
      return false
    }
    const { session } = this
    const isOverdue = this.timeLeftMs() <= 0
    const isHalted = signal.aborted || isOverdue || this.ctx.isPausing()
    const refused = isHalted
      ? null
      : ledger.atomically(() => {
          const pause = ledger.dispatch(loop.id, this.worker.opId)
          if (!pause) {
            this.bind(session.binding)
            this.move('sent', { ran: session.binding })
          }
          return pause
        })
    if (isHalted || refused) {
      const isStopped = await session.stop()
      if (refused) {
        this.move('cancelled', {
          reason: `the budget refused it: ${refused.reason}`,
          endedAt: this.deps.now()
        })
      } else if (isOverdue || signal.aborted) {
        this.giveUp(isOverdue ? RACE_WORKER_REASONS['no-time-to-start'] : null)
      } else {
        this.standDown()
      }
      if (isStopped) {
        await close()
      } else {
        workspaces.keep(workspace.marker, RACE_WORKER_UNSEEN)
      }
      return false
    }
    try {
      await session.send(
        () => composeWorkerPrompt(this.deps, loop, this.worker, start, workspace.targets.workspace),
        endingAfter(this.timeLeftMs(), signal)
      )
    } catch (error) {
      if (!(error instanceof LoopPromptOutcomeUnknownError)) {
        const isLate = this.timeLeftMs() <= 0
        const reason = isLate ? RACE_WORKER_REASONS['no-time-to-start'] : errorMessage(error)
        return this.failUnsent(session, workspace, signal.aborted ? null : reason)
      }
      return this.end(session, workspace, `the prompt may not have arrived: ${error.message}`)
    }
    const { settlement, overrun } = await observeWithinLimit({
      limitMs: this.limitMs(),
      signal,
      observe: (turnSignal) => session.observe(turnSignal),
      activeMs: () => this.limitMs() - this.timeLeftMs(),
      interrupt: () => session.interrupt(),
      stop: () => session.stop(),
      ...(this.deps.sleep ? { sleep: this.deps.sleep } : {})
    })
    if (signal.aborted) {
      await session.interrupt().catch(() => undefined)
    }
    const reason =
      overrun !== null
        ? RACE_WORKER_REASONS['time-up']
        : settlement.kind === 'crashed'
          ? RACE_WORKER_REASONS['agent-ended']
          : null
    return this.end(session, workspace, reason, overrun === 'stopped')
  }

  /** Shows the question with the worker, whose agent no window has to show. */
  private asks(isAsking: boolean): void {
    this.move(this.worker.state, {
      reason: isAsking ? RACE_WORKER_REASONS['waits-for-answer'] : null
    })
    this.ctx.onAsking(isAsking)
  }

  /** The prompt provably never arrived, so what was held for it goes back. */
  private async failUnsent(
    session: RaceSession,
    { marker }: OpenedRaceWorkspace,
    reason: string | null
  ): Promise<false> {
    const { loop, race } = this.ctx
    const isStopped = await session.stop()
    this.giveUp(reason)
    if (isStopped) {
      await this.deps.workspaces.closeMarked(loop, race.id, marker)
    } else {
      this.deps.workspaces.keep(marker, RACE_WORKER_UNSEEN)
    }
    return false
  }

  /** Ends the agent and charges its turn. Its files only count once the process is seen to go. */
  private async end(
    session: RaceSession,
    { marker }: OpenedRaceWorkspace,
    reason: string | null,
    wasStopped = false
  ): Promise<boolean> {
    const { loop } = this.ctx
    this.move('stopping')
    const isGone = wasStopped || (await session.stop())
    const total = await session.readUsage().catch(() => null)
    const activeMs = this.elapsedMs()
    this.deps.ledger.atomically(() => {
      this.bindLate(session)
      this.deps.ledger.settleWorker(loop.id, this.worker.opId, {
        total: this.worker.ran?.sessionId ? total : null,
        isFinal: isGone,
        activeMs: isGone ? activeMs : null
      })
      this.move(isGone ? 'stopped' : 'unknown-end', {
        reason: isGone ? reason : 'nobody saw its agent stop, so its files may still change',
        endedAt: this.deps.now(),
        activeMs
      })
    })
    if (!isGone) {
      this.deps.workspaces.keep(marker, RACE_WORKER_UNSEEN)
    }
    return isGone
  }

  /** Saves what the worker left behind, then removes its worktree. What it said is never read. */
  async submit({
    marker,
    targets
  }: Pick<OpenedRaceWorkspace, 'marker' | 'targets'>): Promise<void> {
    const { loop, race } = this.ctx
    const { store, checkpoints } = this.deps
    try {
      const found = await this.readResult(targets)
      const { diff, unwritable } = found.changes
      const saved = await checkpoints.recordRaceFiles(loop, {
        scope: raceScope(race.id),
        workspace: targets.workspace,
        input: found.input,
        parentSeq: this.ctx.parent.seq,
        ...(unwritable.length > 0
          ? { incomplete: `it can't be applied: ${unwritable.join('; ')}` }
          : {})
      })
      store.atomically(() => {
        const answer = submissionOf(store.require(race.id), this.worker)
        if (answer !== 'accepted') {
          this.move('late', { reason: RACE_WORKER_REASONS['race-moved-on'], diff })
          return
        }
        this.move('submitted', {
          candidateSeq: saved.seq,
          contents: found.contents,
          diff,
          reason: this.worker.reason ?? saved.unsavedReason
        })
      })
    } catch (error) {
      if (this.worker.state !== 'stopped') {
        throw error
      }
      const reason = `its files could not be saved: ${errorMessage(error)}`
      this.move('failed', { reason })
      this.deps.workspaces.keep(marker, reason)
      return
    }
    await this.deps.workspaces.closeMarked(loop, race.id, marker, this.worker.contents)
  }

  private async readResult({ workspace }: LoopTargets) {
    const { loop, start, origin } = this.ctx
    const { tools } = this.deps
    const root = workspace.workspacePath
    const snapshot = await tools.snapshotTree(workspace)
    if (!snapshot) {
      throw new Error('git could not read them')
    }
    const repositories = await repositoriesIn(root, snapshot.treeId)
    if (repositories.length > 0) {
      throw new Error(
        `git can't save a repository inside the workspace: ${repositories.join(', ')}`
      )
    }
    const roots = loop.config.checkpoints?.outputs ?? []
    const outputs = roots.length > 0 ? await readOutputs(root, roots) : null
    const tree = await treeWithoutQuirkyFiles(root, snapshot.treeId)
    const changes = await changesSinceStart(
      workspace,
      tools,
      { tree: start.contents.tree, outputs: origin.outputs },
      { tree, outputs }
    )
    if (!changes) {
      throw new Error('git could not compare them with the start')
    }
    return {
      input: workspaceInput({ tree: snapshot.treeId }, outputs),
      contents: raceContents(tree, outputs),
      changes
    }
  }

  private bind({ agent, sessionId }: RaceBinding): void {
    if (sessionId) {
      this.deps.ledger.bindSession(this.ctx.loop.id, this.worker.opId, {
        sourceKey: sourceKeyOf(agent, sessionId),
        // the session is new, so everything it uses belongs to this turn
        baseline: { costUsd: 0, isPartial: false }
      })
    }
  }

  /** Some agents name their session only once it has a prompt. */
  private bindLate(session: RaceSession): void {
    const { ran } = this.worker
    const sessionId = session.sessionId()
    if (!ran || ran.sessionId || !sessionId) {
      return
    }
    const binding = { ...ran, sessionId }
    this.bind(binding)
    this.move(this.worker.state, { ran: binding })
  }

  /** Nothing was sent. A null reason means that the race was stopped. */
  private giveUp(reason: string | null): void {
    this.endUnsent(
      reason === null ? 'cancelled' : 'failed',
      reason ?? RACE_WORKER_REASONS['race-stopped']
    )
  }

  /** The loop paused before this worker got its prompt, so what was held for it goes back. */
  private standDown(): void {
    this.endUnsent('cancelled', RACE_WORKER_REASONS['loop-paused'])
  }

  private endUnsent(state: 'cancelled' | 'failed', reason: string): void {
    const { ledger, now } = this.deps
    ledger.atomically(() => {
      ledger.release(this.ctx.loop.id, this.worker.opId, this.elapsedMs())
      this.move(state, {
        reason,
        endedAt: now(),
        activeMs: this.elapsedMs()
      })
    })
  }

  private limitMs(): number {
    return this.ctx.race.config.workerMinutes * MINUTE_MS
  }

  /** Setup, launch and turn share one limit, and the whole race has its own. */
  private timeLeftMs(): number {
    const { deadlineAt } = this.ctx.race
    return Math.min(
      this.limitMs() - this.elapsedMs(),
      (deadlineAt ?? Number.POSITIVE_INFINITY) - this.deps.now()
    )
  }

  private elapsedMs(): number {
    return Math.max(0, this.deps.now() - this.startedAt - (this.session?.waitedMs() ?? 0))
  }

  private move(
    state: RaceWorkerState,
    patch: Parameters<LoopRaceStore['moveWorker']>[2] = {}
  ): void {
    this.worker = this.deps.store.moveWorker(this.worker, state, patch)
  }
}
