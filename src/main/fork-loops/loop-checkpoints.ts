import { existsSync } from 'node:fs'
import type { ObjectiveExplanation } from '../../shared/fork-loops/adaptive-observation'
import type {
  LoopAttempt,
  LoopCheckpointList,
  LoopCheckpointReference,
  LoopCheckpointView,
  LoopRestoreRecord
} from '../../shared/fork-loops/loop-checkpoint'
import { checkpointRoles, judgeCheckpoint } from '../../shared/fork-loops/loop-checkpoint-judgement'
import { errorMessage } from './loop-agent-session'
import type { LoopArtifactStore } from './loop-artifact-store'
import type { LoopCheckpointStore, StoredCheckpoint, StoredRestore } from './loop-checkpoint-store'
import { RECENT_CHECKPOINTS_KEPT } from './loop-checkpoint-store'
import { gitWorkspaceRoot, holdTree, isTreeHeld, releaseTrees } from './loop-checkpoint-tree'
import type { StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { manifestDigest, readOutputs } from './loop-output-files'
import { isLoopFile } from './loop-iteration-evidence'
import { treeDiffOf } from './loop-restore-plan'
import type { LoopStore } from './loop-store'
import { parseWorkspaceInput } from './loop-workspace-input'

const DAY_MS = 24 * 60 * 60 * 1000
/** How long an ended loop can still be taken back to its checkpoints. */
export const ENDED_LOOP_FILES_KEPT_MS = 30 * DAY_MS

export type LoopCheckpointsDeps = {
  loops: Pick<LoopStore, 'getLoop' | 'listLoops' | 'listIterations'>
  store: LoopCheckpointStore
  artifacts: LoopArtifactStore
  tools: Pick<LoopEvidenceTools, 'snapshotTree' | 'diffTrees'>
  targets(worktreeId: string): Promise<LoopTargets>
  now(): number
}

export type RecordedState = {
  scope: string
  iteration: LoopAttempt | null
  input: string | null
  explanation: ObjectiveExplanation
  protectedPathHits: readonly string[]
  uncheckedAttempt: boolean
}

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
  constructor(private readonly deps: LoopCheckpointsDeps) {}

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
    const { store } = this.deps
    const { adaptive } = loop.config
    if (!adaptive || !loop.objective) {
      return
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
    const restored = all.some((row) => row.epoch === loop.restoreEpoch)
      ? undefined
      : store.listRestores(loop.id).findLast((restore) => restore.state === 'applied')
    const files = known ?? (await this.saveFiles(loop, state.input))
    const checkpoint = {
      ...judged,
      epoch: loop.restoreEpoch,
      objectiveRevision: loop.objective.revision,
      scope: state.scope,
      iteration: state.iteration,
      input: state.input,
      parentSeq: restored?.checkpoint ?? all.at(-1)?.seq ?? null,
      restoredFrom: restored?.checkpoint ?? null,
      tree: files.tree,
      outputs: files.outputs,
      unsavedReason: files.unsavedReason,
      evidence: explanation.evidence,
      unmet: explanation.unmet,
      cost: {
        iterationsCompleted: loop.iterationsCompleted,
        activeMs: loop.activeMs,
        costUsd: loop.costUsd
      }
    }
    if (known) {
      store.rejudge(loop.id, known.seq, checkpoint)
      return
    }
    store.add(loop.id, checkpoint)
    await this.releaseOld(loop).catch((error: unknown) => {
      console.warn('[loops] checkpoint retention failed:', error)
    })
  }

  async list(loop: StoredLoop): Promise<LoopCheckpointList> {
    const { store } = this.deps
    const rows = store.list(loop.id)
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
    for (const row of rows) {
      const parent = rows.find(({ seq }) => seq === row.parentSeq)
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
        recovery: await this.recoveryOf(loop, row)
      })
    }
    return {
      checkpoints,
      restores: store.listRestores(loop.id).map(toRestoreRecord),
      effects: store.listEffects(loop.id)
    }
  }

  /** Whether two checkpoints hold the same files, the loop's own notes aside. */
  async sameFiles(loop: StoredLoop, a: StoredCheckpoint, b: StoredCheckpoint): Promise<boolean> {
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
        if (store.list(loop.id).some((row) => row.releasedAt === null)) {
          const unsettled = store.listRestores(loop.id).filter(({ state }) => state === 'applying')
          await this.release(loop.id, new Set(), unsettled)
        }
      }
    }
  }

  private async saveFiles(
    loop: StoredLoop,
    input: string | null
  ): Promise<Pick<StoredCheckpoint, 'tree' | 'outputs' | 'unsavedReason'>> {
    const reasons: string[] = []
    const measured = input === null ? null : parseWorkspaceInput(input)
    const targets = await this.deps.targets(loop.worktreeId).catch(() => null)
    if (!targets || !measured) {
      return { tree: null, outputs: null, unsavedReason: 'the workspace could not be read' }
    }
    const { workspacePath, kind } = targets.workspace
    const roots = loop.config.checkpoints?.outputs ?? []
    let tree: StoredCheckpoint['tree'] = null
    if (kind === 'folder' && roots.length === 0) {
      reasons.push('a plain folder has no snapshots; name the outputs to keep')
    } else if (measured.tree !== null) {
      try {
        if (await gitWorkspaceRoot(workspacePath)) {
          tree = await holdTree(workspacePath, loop.id, measured.tree)
        } else {
          reasons.push('the workspace is a subfolder of its git repository')
        }
      } catch (error) {
        reasons.push(`its git snapshot could not be kept: ${errorMessage(error)}`)
      }
    }
    let outputs: StoredCheckpoint['outputs'] = null
    if (roots.length > 0) {
      const saved = await readOutputs(workspacePath, roots, (bytes) =>
        this.deps.artifacts.save(loop.id, bytes)
      )
      // evidence describes the outputs that were measured, not whatever replaced them since
      if (manifestDigest(saved) === measured.outputs) {
        outputs = saved
        reasons.push(...saved.skipped.map(({ path, reason }) => `${path}: ${reason}`))
      } else {
        reasons.push('an output changed after it was measured')
      }
    }
    return { tree, outputs, unsavedReason: reasons.length > 0 ? reasons.join('; ') : null }
  }

  /** Whether going back is possible at all, and what it would leave out. */
  async recoveryOf(
    loop: StoredLoop,
    row: StoredCheckpoint
  ): Promise<LoopCheckpointView['recovery']> {
    if (row.releasedAt !== null) {
      return { state: 'none', reasons: ['its files are no longer kept'] }
    }
    const reasons = row.unsavedReason === null ? [] : [row.unsavedReason]
    const held = row.tree !== null && (await isTreeHeld(row.tree))
    if (row.tree && !held) {
      reasons.push('its git snapshot is gone')
    }
    let saved = 0
    for (const { path, sha256 } of row.outputs?.files ?? []) {
      if (await this.deps.artifacts.has(loop.id, sha256)) {
        saved += 1
      } else {
        reasons.push(`the saved copy of ${path} is missing`)
      }
    }
    if (loop.workspaceKind === 'folder' && row.outputs) {
      reasons.push('only the named outputs are kept; other files in this folder are not')
    }
    const state = !held && saved === 0 ? 'none' : reasons.length > 0 ? 'partial' : 'full'
    return { state, reasons }
  }

  private groups(rows: readonly StoredCheckpoint[]): StoredCheckpoint[][] {
    return [...Map.groupBy(rows, (row) => `${row.objectiveRevision} ${row.scope}`).values()]
  }

  private async releaseOld(loop: StoredLoop): Promise<void> {
    const rows = this.deps.store.list(loop.id)
    const current = rows.filter((row) => row.objectiveRevision === loop.objective?.revision)
    const keep = new Set(rows.slice(-RECENT_CHECKPOINTS_KEPT).map(({ seq }) => seq))
    for (const group of this.groups(current)) {
      const { baseline, best } = checkpointRoles(group)
      for (const row of [baseline, best]) {
        if (row) {
          keep.add(row.seq)
        }
      }
    }
    if (rows.some((row) => row.releasedAt === null && !keep.has(row.seq))) {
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
  }
}
