import { existsSync } from 'node:fs'
import type {
  LoopObservation,
  ObjectiveExplanation
} from '../../shared/fork-loops/adaptive-observation'
import type {
  CheckpointMeasures,
  LoopAttempt,
  LoopCheckpointList,
  LoopCheckpointReference,
  LoopCheckpointView,
  LoopRestoreRecord,
  LoopResultQuestion
} from '../../shared/fork-loops/loop-checkpoint'
import { checkpointRoles, judgeCheckpoint } from '../../shared/fork-loops/loop-checkpoint-judgement'
import { checkpointMeasures } from '../../shared/fork-loops/loop-checkpoint-measures'
import type { ResultCheckpoint } from '../../shared/fork-loops/loop-result-comparison'
import { standsFor } from '../../shared/fork-loops/loop-result-progress'
import { resultReasonText } from '../../shared/fork-loops/loop-result-text'
import { CheckpointSessionQueue } from '../daemon/daemon-checkpoint-session-queue'
import type { LoopArtifactStore } from './loop-artifact-store'
import type { LoopCaller } from './loop-caller'
import type { LoopCheckpointChoiceStore } from './loop-checkpoint-choice-store'
import { savedFilesOf, saveWorkspaceFiles, type SavedFiles } from './loop-checkpoint-files'
import type { LoopCheckpointStore, StoredCheckpoint, StoredRestore } from './loop-checkpoint-store'
import { RECENT_CHECKPOINTS_KEPT } from './loop-checkpoint-store'
import { releaseTrees } from './loop-checkpoint-tree'
import { LoopComparedResults, type ComparedProgress } from './loop-compared-results'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { manifestDigest } from './loop-output-files'
import { isLoopFile } from './loop-iteration-evidence'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import { raceOfScope, raceScope } from './loop-race-records'
import type { LoopRaceStore } from './loop-race-store'
import { treeDiffOf } from './loop-restore-plan'
import type { LoopStore } from './loop-store'

const DAY_MS = 24 * 60 * 60 * 1000
/** How long an ended loop can still be taken back to its checkpoints. */
export const ENDED_LOOP_FILES_KEPT_MS = 30 * DAY_MS

export type LoopCheckpointsDeps = {
  loops: Pick<LoopStore, 'getLoop' | 'listLoops' | 'listIterations'>
  store: LoopCheckpointStore
  choices: LoopCheckpointChoiceStore
  artifacts: LoopArtifactStore
  tools: Pick<LoopEvidenceTools, 'snapshotTree' | 'diffTrees'>
  targets(worktreeId: string): Promise<LoopTargets>
  races?: Pick<LoopRaceStore, 'startOf' | 'openRace' | 'wantedCheckpoints'>
  /** Whether everything the loop spent is known; absent means nobody can say. */
  spendingIsKnown?(loop: StoredLoop): boolean
  now(): number
}

export type RecordedState = {
  scope: string
  iteration: LoopAttempt | null
  input: string | null
  explanation: ObjectiveExplanation
  /** What the explanation rests on. */
  observations: readonly LoopObservation[]
  protectedPathHits: readonly string[]
  uncheckedAttempt: boolean
}

/** Files a race saved, of its start or of one worker. */
export type RaceFiles = {
  scope: string
  workspace: LoopWorkspaceTarget
  input: string
  /** The checkpoint a worker started from; null for the race's own start. */
  parentSeq: number | null
  /** Why a restore could not write all of it, beyond what saving it finds out. */
  incomplete?: string
}

const costOf = ({ iterationsCompleted, activeMs, costUsd }: StoredLoop) => ({
  iterationsCompleted,
  activeMs,
  costUsd
})

const ownRows = (rows: readonly StoredCheckpoint[]): StoredCheckpoint[] =>
  rows.filter(({ scope }) => raceOfScope(scope) === null)

function sameAttempt(a: LoopAttempt | null, b: LoopAttempt | null): boolean {
  return a?.n === b?.n && a?.attempt === b?.attempt
}

/** What a client sees of a restore. */
export function toRestoreRecord({
  changes,
  iteration: _iteration,
  ...restore
}: StoredRestore): LoopRestoreRecord {
  return { ...restore, files: changes.map(({ path }) => path) }
}

/** Keeps the results a loop can go back to. Nothing here writes to a workspace. */
export class LoopCheckpoints {
  private readonly results: LoopComparedResults
  /** A release deletes files over several awaits, and a choice made meanwhile must not lose its own. */
  private readonly retention = new CheckpointSessionQueue()

  constructor(private readonly deps: LoopCheckpointsDeps) {
    this.results = new LoopComparedResults(deps)
  }

  referenceTo(loop: StoredLoop, checkpoint: StoredCheckpoint): LoopCheckpointReference {
    return {
      version: 1,
      loopId: loop.id,
      checkpoint: checkpoint.seq,
      objectiveRevision: checkpoint.objectiveRevision,
      scope: checkpoint.scope,
      attempt: checkpoint.iteration,
      input: checkpoint.input,
      outputs: checkpoint.outputs && manifestDigest(checkpoint.outputs),
      epoch: loop.restoreEpoch
    }
  }

  /** The checkpoints one objective revision and scope are compared by, oldest first. */
  peers(loop: StoredLoop, scope: string): StoredCheckpoint[] {
    return this.deps.store
      .list(loop.id)
      .filter((row) => row.scope === scope && row.objectiveRevision === loop.objective?.revision)
  }

  /** Files a workspace state and what is known about it, or a later judgement of the same state. */
  async record(loop: StoredLoop, state: RecordedState): Promise<void> {
    if (await this.whileSaving(loop.id, () => this.recordOwnFiles(loop, state))) {
      await this.releaseUnwanted(loop.id)
    }
  }

  /** Whether that added a checkpoint. */
  private async recordOwnFiles(loop: StoredLoop, state: RecordedState): Promise<boolean> {
    const { store } = this.deps
    const { adaptive } = loop.config
    if (!adaptive || !loop.objective) {
      return false
    }
    const all = store.list(loop.id)
    const peers = this.peers(loop, state.scope)
    const known = peers.findLast(
      (row) =>
        row.epoch === loop.restoreEpoch &&
        row.input === state.input &&
        sameAttempt(row.iteration, state.iteration)
    )
    const incumbent = checkpointRoles(peers.filter((row) => row !== known)).best
    const { explanation } = state
    const judged = judgeCheckpoint(adaptive, explanation, incumbent?.metrics ?? null, state)
    const restored = this.unmeasuredRestore(loop, all)
    const files = known ?? (await this.saveOwnFiles(loop, state.input))
    const measured = checkpointMeasures(adaptive, state.observations, state)
    const checkpoint = {
      ...judged,
      measures: measured && {
        ...measured,
        sameFilesAs: known
          ? (known.measures?.sameFilesAs ?? null)
          : await this.unchangedSince(
              loop,
              all.find(({ seq }) => seq === restored?.checkpoint),
              files
            ),
        spendingIsKnown: this.deps.spendingIsKnown?.(loop) ?? false
      },
      epoch: loop.restoreEpoch,
      objectiveRevision: loop.objective.revision,
      scope: state.scope,
      iteration: state.iteration,
      input: state.input,
      parentSeq: restored?.checkpoint ?? ownRows(all).at(-1)?.seq ?? null,
      restoredFrom: restored?.checkpoint ?? null,
      tree: files.tree,
      outputs: files.outputs,
      unsavedReason: files.unsavedReason,
      evidence: explanation.evidence,
      unmet: explanation.unmet,
      cost: costOf(loop)
    }
    if (known) {
      store.rejudge(loop.id, known.seq, checkpoint)
    } else {
      store.add(loop.id, checkpoint)
    }
    this.results.forget(loop.id)
    return known === undefined
  }

  /** Saves a race's files under its own scope. They are compared by the race, never by the loop. */
  recordRaceFiles(loop: StoredLoop, files: RaceFiles): Promise<StoredCheckpoint> {
    const { store, artifacts } = this.deps
    return this.whileSaving(loop.id, async () => {
      const saved = await saveWorkspaceFiles(artifacts, loop, files.workspace, files.input)
      const all = store.list(loop.id)
      const reasons = [files.incomplete, saved.unsavedReason].flatMap((reason) => reason ?? [])
      return store.add(loop.id, {
        ...saved,
        unsavedReason: reasons.length > 0 ? reasons.join('; ') : null,
        epoch: loop.restoreEpoch,
        objectiveRevision: loop.objective?.revision ?? 0,
        scope: files.scope,
        iteration: null,
        input: files.input,
        parentSeq:
          files.parentSeq ??
          this.unmeasuredRestore(loop, all)?.checkpoint ??
          ownRows(all).at(-1)?.seq ??
          null,
        restoredFrom: null,
        metrics: null,
        measures: null,
        standing: 'unknown',
        leads: false,
        eligible: false,
        ineligibleReason: 'only its race compares it',
        evidence: [],
        unmet: [],
        cost: costOf(loop)
      })
    })
  }

  /** Runs `save` while nothing is released: a release deletes files that no row names yet. */
  whileSaving<T>(loopId: string, save: () => Promise<T>): Promise<T> {
    return this.retention.run(loopId, save)
  }

  /** Lets go of files nobody can still want. A failure is tried again next time. */
  releaseUnwanted(loopId: string): Promise<void> {
    return this.retention
      .run(loopId, () => this.releaseOld(loopId))
      .catch((error: unknown) => {
        console.warn('[loops] checkpoint retention failed:', error)
      })
  }

  /** The restore that put the files there, until the loop has measured them itself. */
  private unmeasuredRestore(
    loop: StoredLoop,
    rows: readonly StoredCheckpoint[]
  ): StoredRestore | undefined {
    return ownRows(rows).some((row) => row.epoch === loop.restoreEpoch)
      ? undefined
      : this.deps.store.listRestores(loop.id).findLast(({ state }) => state === 'applied')
  }

  private async saveOwnFiles(loop: StoredLoop, input: string | null): Promise<SavedFiles> {
    const targets = await this.deps.targets(loop.worktreeId).catch(() => null)
    return saveWorkspaceFiles(this.deps.artifacts, loop, targets?.workspace ?? null, input)
  }

  async list(loop: StoredLoop): Promise<LoopCheckpointList> {
    const { store } = this.deps
    const all = store.list(loop.id)
    const rows = ownRows(all)
    const roles = new Map<number, LoopCheckpointView['roles']>()
    for (const group of this.groups(rows)) {
      const { baseline, best, latest } = checkpointRoles(group)
      for (const [role, row] of [
        ['baseline', baseline],
        ['best', best],
        ['latest', latest]
      ] as const) {
        if (row) {
          roles.set(row.seq, [...(roles.get(row.seq) ?? []), role])
        }
      }
    }
    const checkpoints: LoopCheckpointView[] = []
    const savedFiles = new Map<number, ResultCheckpoint['files']>()
    for (const row of rows) {
      const parent = all.find(({ seq }) => seq === row.parentSeq)
      const { files, recovery } = await savedFilesOf(this.deps.artifacts, loop, row)
      savedFiles.set(row.seq, files)
      checkpoints.push({
        reference: this.referenceTo(loop, row),
        at: row.at,
        roles: roles.get(row.seq) ?? [],
        parent: parent ? { checkpoint: parent.seq, attempt: parent.iteration } : null,
        restoredFrom: row.restoredFrom,
        metrics: row.metrics,
        standing: row.standing,
        evidence: row.evidence,
        unmet: row.unmet,
        eligible: row.eligible,
        ineligibleReason: row.ineligibleReason,
        withdrawnReason: row.withdrawnReason,
        cost: row.cost,
        recovery
      })
    }
    const comparison = this.results.compare(loop, savedFiles)
    return {
      checkpoints,
      restores: store.listRestores(loop.id).map(toRestoreRecord),
      effects: store.listEffects(loop.id),
      ...(comparison ? { comparison } : {})
    }
  }

  /** What a stopped loop asks about its results. It never breaks the list it is shown in. */
  openChoice(loop: StoredLoop): LoopResultQuestion | undefined {
    try {
      return this.results.openQuestion(loop)
    } catch (error) {
      console.warn('[loops] could not compare the results of a loop:', error)
      return undefined
    }
  }

  /** Null for a goal without trade-offs, whose own metric says how it got on. */
  comparedProgress(loop: StoredLoop): ComparedProgress | null {
    return this.results.progress(loop)
  }

  hasChoice(loopId: string): boolean {
    return this.deps.choices.get(loopId) !== null
  }

  /** Stops counting a checkpoint whose result wasn't reproduced. */
  withdraw(loopId: string, checkpoint: number, reason: string): void {
    this.deps.store.withdraw(loopId, checkpoint, reason)
    this.results.forget(loopId)
  }

  /** Keeps the files of the result a person prefers; null lets go of an earlier choice. */
  choose(loopId: string, checkpoint: number | null, caller: LoopCaller | undefined): Promise<void> {
    return this.retention.run(loopId, async () => {
      const { choices } = this.deps
      if (checkpoint === null) {
        choices.clear(loopId)
      } else {
        const named = this.resultOf(loopId, checkpoint).checkpoint
        const files = await this.filesOnDisk(loopId, named)
        // compared again, because the goal or the results may have changed while the disk was read
        const { checkpoint: chosen } = this.resultOf(loopId, checkpoint, new Map([[named, files]]))
        choices.set(loopId, chosen, caller)
      }
      this.results.forget(loopId)
    })
  }

  /** The result `checkpoint` is a measurement of; once `files` are known it must be selectable. */
  private resultOf(
    loopId: string,
    checkpoint: number,
    files?: ReadonlyMap<number, ResultCheckpoint['files']>
  ): { checkpoint: number } {
    const loop = this.deps.loops.getLoop(loopId)
    const comparison = loop && this.results.compare(loop, files)
    if (!comparison || !loop.config.adaptive) {
      throw new LoopStoreError(
        'loop_invalid_transition',
        'This loop compares no results, so there is nothing to choose'
      )
    }
    if (!this.deps.store.get(loopId, checkpoint)) {
      throw new LoopStoreError(
        'loop_checkpoint_unavailable',
        `Loop ${loopId} has no checkpoint ${checkpoint}`
      )
    }
    const result = comparison.results.find(standsFor(checkpoint))
    if (!result || (files && !result.selectable)) {
      const { adaptive } = loop.config
      const reasons = result?.reasons.map((reason) => resultReasonText(reason, adaptive))
      throw new LoopStoreError(
        'loop_checkpoint_unavailable',
        `Checkpoint ${checkpoint} can't be chosen: ${reasons?.join('; ') ?? 'it is not one of the results compared'}`
      )
    }
    return result
  }

  private async filesOnDisk(loopId: string, seq: number): Promise<ResultCheckpoint['files']> {
    const loop = this.deps.loops.getLoop(loopId)
    const row = this.deps.store.get(loopId, seq)
    return loop && row ? (await savedFilesOf(this.deps.artifacts, loop, row)).files : 'missing'
  }

  private async unchangedSince(
    loop: StoredLoop,
    restored: StoredCheckpoint | undefined,
    files: SavedFiles
  ): Promise<CheckpointMeasures['sameFilesAs']> {
    const isSame = restored && (await this.sameFiles(loop, restored, files).catch(() => false))
    return isSame ? restored.seq : null
  }

  /** Whether two checkpoints hold the same files, the loop's own notes aside. */
  async sameFiles(loop: StoredLoop, a: SavedFiles, b: SavedFiles): Promise<boolean> {
    if (a.unsavedReason !== null || b.unsavedReason !== null) {
      return false
    }
    if ((a.outputs && manifestDigest(a.outputs)) !== (b.outputs && manifestDigest(b.outputs))) {
      return false
    }
    if (!a.tree || !b.tree) {
      return a.tree === b.tree && a.outputs !== null
    }
    const { workspace } = await this.deps.targets(loop.worktreeId)
    const changed = await treeDiffOf(workspace, this.deps.tools)(a.tree.id, b.tree.id)
    return changed !== null && changed.every(isLoopFile)
  }

  /** Lets go of the files of loops that ended long ago; their rows still say what was tried. */
  async releaseEnded(): Promise<void> {
    const { loops, store } = this.deps
    for (const loop of loops.listLoops()) {
      if (loop.endedAt !== null && loop.endedAt < this.deps.now() - ENDED_LOOP_FILES_KEPT_MS) {
        await this.retention.run(loop.id, async () => {
          const keep = this.results.chosenCheckpoints(loop)
          if (this.hasFilesOutside(loop.id, keep)) {
            const unsettled = store
              .listRestores(loop.id)
              .filter(({ state }) => state === 'applying')
            await this.release(loop.id, keep, unsettled)
          }
        })
      }
    }
  }

  /** Whether going back is possible at all, and what it would leave out. */
  async recoveryOf(
    loop: StoredLoop,
    row: StoredCheckpoint
  ): Promise<LoopCheckpointView['recovery']> {
    return (await savedFilesOf(this.deps.artifacts, loop, row)).recovery
  }

  private groups(rows: readonly StoredCheckpoint[]): StoredCheckpoint[][] {
    return [...Map.groupBy(rows, (row) => `${row.objectiveRevision} ${row.scope}`).values()]
  }

  private hasFilesOutside(loopId: string, keep: ReadonlySet<number>): boolean {
    return this.deps.store.list(loopId).some((row) => row.releasedAt === null && !keep.has(row.seq))
  }

  private async releaseOld(loopId: string): Promise<void> {
    // read when its turn comes, because a choice may have been made while it waited
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      return
    }
    const all = this.deps.store.list(loop.id)
    const rows = ownRows(all)
    const current = rows.filter((row) => row.objectiveRevision === loop.objective?.revision)
    // by scope, because files are filed before their race can name them
    const racing = this.deps.races?.openRace(loop.id)
    const ofOpenRace = racing ? all.filter(({ scope }) => scope === raceScope(racing.id)) : []
    const keep = new Set([
      ...rows.slice(-RECENT_CHECKPOINTS_KEPT).map(({ seq }) => seq),
      ...ofOpenRace.map(({ seq }) => seq),
      ...this.results.wantedCheckpoints(loop),
      ...(this.deps.races?.wantedCheckpoints(loop.id) ?? [])
    ])
    for (const group of this.groups(current)) {
      const { baseline, best } = checkpointRoles(group)
      for (const row of [baseline, best]) {
        if (row) {
          keep.add(row.seq)
        }
      }
    }
    if (this.hasFilesOutside(loop.id, keep)) {
      await this.release(loop.id, keep, this.deps.store.listRestores(loop.id))
    }
  }

  private async release(
    loopId: string,
    keep: ReadonlySet<number>,
    restores: readonly StoredRestore[]
  ): Promise<void> {
    const rows = this.deps.store.list(loopId)
    const kept = rows.filter((row) => keep.has(row.seq))
    const copies = [
      ...kept.flatMap((row) => row.outputs?.files ?? []),
      ...restores.flatMap(({ changes }) => changes.flatMap(({ before }) => before ?? []))
    ]
    await this.deps.artifacts.keepOnly(loopId, new Set(copies.map(({ sha256 }) => sha256)))
    const refs = new Set(kept.flatMap((row) => row.tree?.ref ?? []))
    for (const directory of new Set(rows.flatMap((row) => row.tree?.gitCommonDir ?? []))) {
      // a deleted repository took its trees with it
      if (existsSync(directory)) {
        await releaseTrees(directory, loopId, refs)
      }
    }
    // last, so a release that failed part-way is tried again
    this.deps.store.release(loopId, keep)
    this.results.forget(loopId)
  }
}
