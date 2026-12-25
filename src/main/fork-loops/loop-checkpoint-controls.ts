import type {
  LoopCheckpointResults,
  LoopRestoreSelection
} from '../../shared/fork-loops/loop-checkpoint-api'
import type { LoopAgentPane } from './loop-adaptive-columns'
import type { LoopCaller } from './loop-caller'
import type { LoopCheckpointRecording } from './loop-checkpoint-recorder'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import { assertMayResumeLoop, assertNotOwnAgent } from './loop-limit-guard'
import type { LoopRestoreOrder } from './loop-owner-decision-store'
import type { LoopOwnerDecisions } from './loop-owner-decisions'
import { raceOfScope } from './loop-race-records'
import type { RestoreRequest } from './loop-restores'
import type { LoopStore } from './loop-store'

export type LoopCheckpointControlsDeps = {
  loops: Pick<LoopStore, 'getLoop' | 'listLoops' | 'listIterations' | 'updateLoop'>
  recording: LoopCheckpointRecording
  runtime: LoopDriverRuntime
  decisions?: Pick<LoopOwnerDecisions, 'assertNoneRunning' | 'keepCurrentFiles'>
  /** Whether the loop's driver may still start or finish an iteration. */
  isDriving(loopId: string): boolean
  publish(loopId: string): void
  /** Panes of the loop's race workers, which can't act for a person either. */
  raceWorkers?(loopId: string): readonly LoopAgentPane[]
}

/** What a person can do with a loop's checkpoints: compare, choose, preview, copy out, restore or keep. */
export class LoopCheckpointControls {
  private readonly restoring = new Set<string>()
  private settling: Promise<void> = Promise.resolve()

  constructor(private readonly deps: LoopCheckpointControlsDeps) {}

  /** Finishes what an earlier process left behind. Whatever fails here is tried again on resume. */
  start(): void {
    // retention is part of settling, so it never deletes a copy that a restore is relying on
    this.settling = this.settleAll()
      .then(() => this.deps.recording.checkpoints.releaseEnded())
      .catch((error: unknown) => console.warn('[loops] checkpoint retention failed:', error))
  }

  /** Resolves once what `start` finishes is over; it never rejects. */
  settled(): Promise<void> {
    return this.settling
  }

  /** Whether `readyToRun` has anything to do; a loop without restores resumes at once. */
  mustSettle(loopId: string): boolean {
    return this.restoring.has(loopId) || this.deps.recording.restores.isInterrupted(loopId)
  }

  /** Call before a loop runs again; it must never start on files a restore left half-written. */
  async readyToRun(loopId: string): Promise<void> {
    await this.settling
    await this.exclusively(loopId, () => this.deps.recording.restores.settleInterrupted(loopId))
  }

  /** The last iteration there is, so that none so far counts against the allowance. */
  exploredThrough(loopId: string): number {
    return this.deps.loops.listIterations(loopId, { limit: 1 }).at(-1)?.n ?? 0
  }

  async list(loopId: string): Promise<LoopCheckpointResults['list']> {
    return this.deps.recording.checkpoints.list(this.loop(loopId))
  }

  async preview(loopId: string, checkpoint: number): Promise<LoopCheckpointResults['preview']> {
    await this.settling
    this.requireIdle(loopId)
    return this.exclusively(loopId, () =>
      this.deps.recording.restores.preview(this.loop(loopId), checkpoint)
    )
  }

  async apply(
    loopId: string,
    { checkpoint, token, paths, includeNotOwned = false }: LoopRestoreSelection,
    caller?: LoopCaller
  ): Promise<LoopCheckpointResults['apply']> {
    this.assertForPerson(loopId, caller)
    const { store, checkpoints } = this.deps.recording
    const stored = store.get(loopId, checkpoint)
    if (!stored) {
      throw new LoopStoreError(
        'loop_checkpoint_unavailable',
        `Loop ${loopId} has no checkpoint ${checkpoint}`
      )
    }
    if (raceOfScope(stored.scope) !== null) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        'This result belongs to a race, which applies one result only. Answer the race instead.'
      )
    }
    await this.settling
    this.deps.decisions?.assertNoneRunning(loopId)
    return this.restore(loopId, () => ({
      trigger: 'user',
      reference: checkpoints.referenceTo(this.loop(loopId), stored),
      token,
      paths,
      includeNotOwned
    }))
  }

  /** Throws when a restore would have to wait for other work on the same files. */
  assertMayRestore(loopId: string): void {
    this.requireIdle(loopId)
    this.requireNoRestore(loopId)
    const working = this.deps.recording.writers.workingNow(this.loop(loopId))
    if (working.length > 0) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        `Nothing was restored, because someone is still at work in this workspace: ${working.join(', ')}`
      )
    }
  }

  /** Makes a restore the loop's owner approved, from the preview they saw. */
  async applyApproved(loopId: string, order: LoopRestoreOrder): Promise<'applied' | 'failed'> {
    await this.settling
    const { state, reason } = await this.restore(loopId, () => ({
      trigger: 'user',
      ...order,
      includeNotOwned: false
    }))
    if (state === 'applied') {
      return 'applied'
    }
    if (this.loop(loopId).state === 'paused') {
      const pauseDetail = `checkpoint ${order.reference.checkpoint} was not restored: ${reason ?? state}`
      this.deps.loops.updateLoop(loopId, { pauseDetail })
    }
    return 'failed'
  }

  async export(loopId: string, checkpoint: number): Promise<LoopCheckpointResults['export']> {
    return this.deps.recording.restores.export(this.loop(loopId), checkpoint)
  }

  /** Keeps the files of the result a person prefers, or of none. It writes nothing in the workspace. */
  async choose(
    loopId: string,
    checkpoint: number | null,
    caller?: LoopCaller
  ): Promise<LoopCheckpointResults['choose']> {
    // on a Standard loop too: clearing would let go of files its owner chose under an earlier goal
    assertNotOwnAgent(this.guarded(this.loop(loopId), caller))
    await this.settling
    await this.deps.recording.checkpoints.choose(loopId, checkpoint, caller)
    this.deps.publish(loopId)
    return this.list(loopId)
  }

  /** Accepts the files as they are: no iteration so far counts against the allowance any more. */
  async keepCurrent(
    loopId: string,
    caller?: LoopCaller
  ): Promise<LoopCheckpointResults['keepCurrent']> {
    this.assertForPerson(loopId, caller)
    this.deps.decisions?.assertNoneRunning(loopId)
    this.deps.decisions?.keepCurrentFiles(loopId, caller)
    this.deps.loops.updateLoop(loopId, { exploredThrough: this.exploredThrough(loopId) })
    this.deps.publish(loopId)
    return this.list(loopId)
  }

  async recordEffect(
    loopId: string,
    description: string,
    caller?: LoopCaller
  ): Promise<LoopCheckpointResults['recordEffect']> {
    // an effect is part of what a person reads before they answer
    assertMayResumeLoop(this.guarded(this.loop(loopId), caller))
    const last = this.deps.loops.listIterations(loopId, { limit: 1 }).at(-1)
    return this.deps.recording.store.addEffect(loopId, {
      kind: 'reported',
      description,
      iteration: last ? { n: last.n, attempt: last.attempt } : null
    })
  }

  private async settleAll(): Promise<void> {
    const { loops, recording } = this.deps
    for (const { id } of loops.listLoops()) {
      if (recording.restores.isInterrupted(id)) {
        await this.exclusively(id, () => recording.restores.settleInterrupted(id))
          .then(() => this.deps.publish(id))
          .catch((error: unknown) =>
            console.warn('[loops] an interrupted restore is still open:', error)
          )
      }
    }
  }

  private loop(loopId: string): StoredLoop {
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
    }
    return loop
  }

  private requireIdle(loopId: string): void {
    const { state } = this.loop(loopId)
    if (state === 'running' || state === 'needs-you' || this.deps.isDriving(loopId)) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        `Loop ${loopId} is at work; pause it and wait for the iteration to end`
      )
    }
  }

  private guarded(loop: StoredLoop, caller: LoopCaller | undefined) {
    const { runtime, raceWorkers } = this.deps
    return { loop, caller, runtime, raceWorkers: raceWorkers?.(loop.id) ?? [] }
  }

  /** On a Standard loop its agent may do what a person can. */
  private assertForPerson(loopId: string, caller: LoopCaller | undefined): void {
    const loop = this.loop(loopId)
    if (loop.config.adaptive) {
      assertNotOwnAgent(this.guarded(loop, caller))
    }
  }

  private async restore(
    loopId: string,
    request: () => RestoreRequest
  ): Promise<LoopCheckpointResults['apply']> {
    const { recording, publish } = this.deps
    this.requireIdle(loopId)
    const restored = await this.exclusively(loopId, () =>
      recording.restores.restore(loopId, request())
    )
    publish(loopId)
    return restored
  }

  private requireNoRestore(loopId: string): void {
    if (this.restoring.has(loopId)) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        `Another restore of loop ${loopId} is still running`
      )
    }
  }

  private async exclusively<T>(loopId: string, task: () => Promise<T>): Promise<T> {
    this.requireNoRestore(loopId)
    this.restoring.add(loopId)
    try {
      return await task()
    } finally {
      this.restoring.delete(loopId)
    }
  }
}
