import type {
  LoopCheckpointResults,
  LoopRestoreSelection
} from '../../shared/fork-loops/loop-checkpoint-api'
import type { LoopCheckpointRecording } from './loop-checkpoint-recorder'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopStore } from './loop-store'

export type LoopCheckpointControlsDeps = {
  loops: Pick<LoopStore, 'getLoop' | 'listLoops' | 'listIterations' | 'updateLoop'>
  recording: LoopCheckpointRecording
  /** Whether the loop's driver may still start or finish an iteration. */
  isDriving(loopId: string): boolean
  publish(loopId: string): void
}

/** What a person can do with a loop's checkpoints: compare, preview, copy out, restore or keep. */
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
    { checkpoint, token, paths, includeNotOwned = false }: LoopRestoreSelection
  ): Promise<LoopCheckpointResults['apply']> {
    const { store, checkpoints, restores } = this.deps.recording
    const stored = store.get(loopId, checkpoint)
    if (!stored) {
      throw new LoopStoreError(
        'loop_checkpoint_unavailable',
        `Loop ${loopId} has no checkpoint ${checkpoint}`
      )
    }
    await this.settling
    this.requireIdle(loopId)
    const restored = await this.exclusively(loopId, () =>
      restores.restore(loopId, {
        trigger: 'user',
        reference: checkpoints.referenceTo(this.loop(loopId), stored),
        token,
        paths,
        includeNotOwned
      })
    )
    this.deps.publish(loopId)
    return restored
  }

  async export(loopId: string, checkpoint: number): Promise<LoopCheckpointResults['export']> {
    return this.deps.recording.restores.export(this.loop(loopId), checkpoint)
  }

  /** Accepts the files as they are: no iteration so far counts against the allowance any more. */
  async keepCurrent(loopId: string): Promise<LoopCheckpointResults['keepCurrent']> {
    this.loop(loopId)
    this.deps.loops.updateLoop(loopId, { exploredThrough: this.exploredThrough(loopId) })
    this.deps.publish(loopId)
    return this.list(loopId)
  }

  async recordEffect(
    loopId: string,
    description: string
  ): Promise<LoopCheckpointResults['recordEffect']> {
    this.loop(loopId)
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
        await this.exclusively(id, () => recording.restores.settleInterrupted(id)).catch(
          (error: unknown) => console.warn('[loops] an interrupted restore is still open:', error)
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

  private async exclusively<T>(loopId: string, task: () => Promise<T>): Promise<T> {
    if (this.restoring.has(loopId)) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        `Another restore of loop ${loopId} is still running`
      )
    }
    this.restoring.add(loopId)
    try {
      return await task()
    } finally {
      this.restoring.delete(loopId)
    }
  }
}
