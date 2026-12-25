import type { LoopRestoreRecord } from '../../shared/fork-loops/loop-checkpoint'
import type { LoopCheckpointStore, StoredCheckpoint } from './loop-checkpoint-store'
import type { LoopCheckpoints } from './loop-checkpoints'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { readOutputs } from './loop-output-files'
import { isRaceWaiting, type StoredRace } from './loop-race-records'
import type { LoopRaceStore } from './loop-race-store'
import { contentsKey, raceContents, treeWithoutLoopFiles } from './loop-race-tree'
import type { LoopRestores } from './loop-restores'
import type { LoopStore } from './loop-store'

export type RaceApplicationDeps = {
  loops: Pick<LoopStore, 'getLoop'>
  store: LoopRaceStore
  checkpoints: Pick<LoopCheckpoints, 'referenceTo'>
  checkpointStore: Pick<LoopCheckpointStore, 'get' | 'listRestores'>
  restores: Pick<LoopRestores, 'restore' | 'settleInterrupted'>
  tools: Pick<LoopEvidenceTools, 'snapshotTree'>
  targets(worktreeId: string): Promise<LoopTargets>
}

export type RaceChoice = { checkpoint: number; token: string; paths: readonly string[] }

const UNCHECKED_MIX =
  'Files changed while the result was applied, so nobody has checked this mix together.'

/** Writes the one result of a race into the loop's workspace. Every way of doing so is here. */
export class RaceResultApplier {
  constructor(private readonly deps: RaceApplicationDeps) {}

  /** Applies what the race picked by itself, and all of it or nothing. */
  async applySelected(
    race: StoredRace,
    control: { signal: AbortSignal; isPausing(): boolean }
  ): Promise<void> {
    const { store, loops } = this.deps
    if (control.isPausing()) {
      store.move(race, 'needs-choice', {
        reason: 'The loop was paused before the result was applied.'
      })
      return
    }
    const applying = this.begin(race, this.selectedOf(race))
    let isNotNow = false
    const record = await this.deps.restores.restore(race.loopId, {
      trigger: 'automatic',
      exact: true,
      reference: this.referenceTo(applying),
      stands: () => {
        const now = store.require(race.id)
        return (
          now.state === 'applying' &&
          now.revision === applying.revision &&
          !control.isPausing() &&
          !control.signal.aborted &&
          loops.getLoop(race.loopId)?.objective?.revision === race.start?.objective.revision
        )
      },
      onNotNow: () => {
        isNotNow = true
      }
    })
    await this.finish(applying, record, isNotNow ? 'needs-choice' : 'conflict')
  }

  /** Applies the files a person picked from the preview of a result the race left open. */
  async applyChosen(race: StoredRace, { checkpoint, token, paths }: RaceChoice): Promise<void> {
    const isOffered =
      checkpoint === race.selected || race.report?.alternatives.includes(checkpoint) === true
    if (!isRaceWaiting(race) || race.purpose === 'compare' || !isOffered) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        'This race has no such result to apply. Export it instead.'
      )
    }
    const applying = this.begin(race, checkpoint)
    const record = await this.deps.restores.restore(race.loopId, {
      trigger: 'user',
      reference: this.referenceTo(applying),
      token,
      paths,
      includeNotOwned: false
    })
    await this.finish(applying, record, 'conflict')
  }

  /** Reads how an application ended that Quirky stopped during. It never tries one again. */
  async recover(race: StoredRace): Promise<void> {
    await this.deps.restores.settleInterrupted(race.loopId)
    const [record] = this.appliedSince(race)
    if (record) {
      await this.finish(race, record, 'needs-choice')
      return
    }
    this.deps.store.move(race, 'needs-choice', {
      reason: 'Quirky stopped while it applied the result, so nothing was applied.'
    })
  }

  private begin(race: StoredRace, checkpoint: number): StoredRace {
    const { store, checkpointStore } = this.deps
    return store.atomically(() => {
      if (race.restoresBefore !== null && this.appliedSince(race).length > 0) {
        throw new LoopStoreError(
          'loop_invalid_transition',
          'This race has already applied a result.'
        )
      }
      return store.move(race, 'applying', {
        selected: checkpoint,
        restoresBefore: checkpointStore.listRestores(race.loopId).at(-1)?.seq ?? 0
      })
    })
  }

  private appliedSince({ loopId, selected, restoresBefore }: StoredRace) {
    return this.deps.checkpointStore
      .listRestores(loopId)
      .filter(
        ({ seq, checkpoint, state }) =>
          state === 'applied' && checkpoint === selected && seq > (restoresBefore ?? 0)
      )
  }

  private async finish(
    race: StoredRace,
    { state, reason }: Pick<LoopRestoreRecord, 'state' | 'reason'>,
    refused: 'needs-choice' | 'conflict'
  ): Promise<void> {
    const { store } = this.deps
    if (state !== 'applied') {
      const detail = reason ?? 'the files could not be written'
      store.move(race, refused, { reason: `Nothing was applied: ${detail}` })
      return
    }
    // stored before the look at the files, which must not leave a finished application open
    const applied = store.move(race, 'applied', { reason: null })
    if (!(await this.holdsResult(race).catch(() => false))) {
      store.move(applied, 'applied', { reason: UNCHECKED_MIX })
    }
  }

  private async holdsResult(race: StoredRace): Promise<boolean> {
    const loop = this.loopOf(race)
    const { workspace } = await this.deps.targets(loop.worktreeId)
    const roots = loop.config.checkpoints?.outputs ?? []
    const snapshot = await this.deps.tools.snapshotTree(workspace)
    const checked = this.deps.store
      .workers(race.id)
      .find(({ candidateSeq }) => candidateSeq === race.selected)?.contents
    if (!snapshot || !checked) {
      return false
    }
    const outputs = roots.length > 0 ? await readOutputs(workspace.workspacePath, roots) : null
    const tree = await treeWithoutLoopFiles(workspace.workspacePath, snapshot.treeId)
    return contentsKey(raceContents(tree, outputs)) === contentsKey(checked)
  }

  private referenceTo(race: StoredRace) {
    const checkpoint: StoredCheckpoint | null = this.deps.checkpointStore.get(
      race.loopId,
      this.selectedOf(race)
    )
    if (!checkpoint) {
      throw new LoopStoreError('loop_checkpoint_unavailable', "The race's result is gone")
    }
    return this.deps.checkpoints.referenceTo(this.loopOf(race), checkpoint)
  }

  private selectedOf({ id, selected }: StoredRace): number {
    if (selected === null) {
      throw new Error(`race ${id} selected nothing`)
    }
    return selected
  }

  private loopOf({ loopId }: StoredRace): StoredLoop {
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
    }
    return loop
  }
}
