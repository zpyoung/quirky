import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  staleReferenceReason,
  type LoopAttempt,
  type LoopCheckpointReference,
  type LoopRestorePreview,
  type LoopRestoreRecord
} from '../../shared/fork-loops/loop-checkpoint'
import type { WorkspaceLockMap } from '../native-chat/checkpoints/rewind-checkpoint-workspace-fence'
import { putBackChanges } from '../native-chat/turn-review/revert/backed-up-changes'
import { errorMessage } from './loop-agent-session'
import type { StoredCheckpoint, StoredRestore, WorkspaceStep } from './loop-checkpoint-store'
import { exportTree, isTreeHeld, patchBetweenTrees } from './loop-checkpoint-tree'
import { toRestoreRecord, type LoopCheckpoints, type LoopCheckpointsDeps } from './loop-checkpoints'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopTargets } from './loop-driver-types'
import { writeOutputs } from './loop-output-files'
import { raceOfScope } from './loop-race-records'
import {
  planRestore,
  planToken,
  readWorkspaceState,
  type PlannedFile,
  type RestorePlan
} from './loop-restore-plan'
import { applyRestore, type RestoreTransactionDeps } from './loop-restore-transaction'
import type { LoopWorkspaceWriters } from './loop-workspace-writers'

const PREVIEW_DIFF_LIMIT = 64 * 1024
const TREE_NOT_COMPARED = 'the git snapshot could not be compared with the workspace'

export type LoopRestoresDeps = LoopCheckpointsDeps & {
  fence: Pick<WorkspaceLockMap, 'runRestore'>
  writers: Pick<LoopWorkspaceWriters, 'workingNowOrShown'>
  unsavedText?: RestoreTransactionDeps['unsavedText']
  /** Where disposable copies go. They belong to the person; Quirky never deletes one. */
  exportRoot(): string
}

export type RestoreRequest = {
  reference: LoopCheckpointReference
} &
  /** `stands` says whether the loop still wants this once it holds the fence. */
  (
    | {
        trigger: 'automatic'
        stands(): boolean
        /** Writes nothing at all when a planned file isn't the loop's to change. */
        exact?: true
        /** Told that the files were no obstacle, so a later try can still succeed. */
        onNotNow?(): void
      }
    | { trigger: 'user'; token: string; paths: readonly string[]; includeNotOwned: boolean }
  )

function unavailable(message: string): never {
  throw new LoopStoreError('loop_checkpoint_unavailable', message)
}

const describe = ({ path, reason }: PlannedFile): string => (reason ? `${path}: ${reason}` : path)

/**
 * Takes a loop's workspace back to a checkpoint. Only `restore` and `settleInterrupted` write to it,
 * and both hold the restore fence the native chat rewind and turn undo use.
 */
export class LoopRestores {
  constructor(
    private readonly deps: LoopRestoresDeps,
    private readonly checkpoints: LoopCheckpoints
  ) {}

  async preview(loop: StoredLoop, seq: number): Promise<LoopRestorePreview> {
    await this.settleInterrupted(loop.id)
    const checkpoint = this.require(loop.id, seq)
    const recovery = await this.checkpoints.recoveryOf(loop, checkpoint)
    if (recovery.state === 'none') {
      unavailable(`Checkpoint ${seq} cannot be restored: ${recovery.reasons.join('; ')}`)
    }
    const { workspace } = await this.deps.targets(loop.worktreeId)
    const plan = await this.plan(loop, checkpoint, workspace)
    const reference = this.checkpoints.referenceTo(loop, checkpoint)
    const patch = await this.patchOf(workspace, checkpoint, plan, plan.files)
    return {
      reference,
      token: planToken(reference, plan),
      files: plan.files.map(({ disk: _disk, ...file }) => file),
      ...patch,
      effects: this.deps.store.listEffects(loop.id, checkpoint.afterEffect),
      recovery:
        checkpoint.tree && !plan.treeUsable
          ? { state: 'partial', reasons: [...recovery.reasons, TREE_NOT_COMPARED] }
          : recovery
    }
  }

  /**
   * Takes the workspace back to a checkpoint. Everything is read again inside the fence, so whoever
   * held it before this is seen, and a request made from an older state is refused with a diff.
   */
  async restore(loopId: string, request: RestoreRequest): Promise<LoopRestoreRecord> {
    const { store, fence, tools } = this.deps
    await this.settleInterrupted(loopId)
    const { worktreeId } = this.requireLoop(loopId)
    const { workspace } = await this.deps.targets(worktreeId)
    const restored = await fence.runRestore(
      workspace.workspacePath,
      async (): Promise<StoredRestore> => {
        const loop = this.requireLoop(loopId)
        const checkpoint = store.get(loopId, request.reference.checkpoint)
        const iteration = this.lastSettled(loopId)
        const notNow = (reason: string, diff: string | null): StoredRestore => {
          if (request.trigger === 'automatic') {
            request.onNotNow?.()
          }
          return refuse(reason, diff)
        }
        const refuse = (reason: string, diff: string | null): StoredRestore =>
          store.addRestore(loopId, {
            checkpoint: request.reference.checkpoint,
            trigger: request.trigger,
            iteration,
            changes: [],
            state: 'conflict',
            reason,
            diff
          })
        const stale = staleReferenceReason(
          request.reference,
          checkpoint && {
            reference: this.checkpoints.referenceTo(loop, checkpoint),
            withdrawnReason: checkpoint.withdrawnReason
          }
        )
        if (!checkpoint || checkpoint.releasedAt !== null || stale !== null) {
          return notNow(stale ?? 'its files are no longer kept', null)
        }
        const plan = await this.plan(loop, checkpoint, workspace)
        const { diff } = await this.patchOf(workspace, checkpoint, plan, plan.files)
        const chosen = this.choose(loop, checkpoint, plan, request)
        if ('conflict' in chosen) {
          return refuse(chosen.conflict, diff)
        }
        const working = await this.deps.writers.workingNowOrShown(loop)
        if (working.length > 0) {
          return notNow(`still at work in this workspace: ${working.join(', ')}`, diff)
        }
        if (request.trigger === 'automatic' && !request.stands()) {
          return notNow('the loop was paused, stopped or edited meanwhile', diff)
        }
        const outcome = await this.checkpoints.whileSaving(loopId, () =>
          applyRestore(this.deps, {
            loopId,
            workspaceId: loop.worktreeId,
            root: workspace.workspacePath,
            checkpoint: checkpoint.seq,
            trigger: request.trigger,
            iteration,
            changes: chosen.changes,
            now: plan.now,
            readState: () => readWorkspaceState(workspace, tools, checkpoint.outputs?.roots),
            exploredThrough: iteration?.n ?? 0
          })
        )
        if (outcome.state === 'conflict') {
          return refuse(outcome.reason, diff)
        }
        return outcome.state === 'applied'
          ? outcome.restore
          : {
              ...outcome.restore,
              state: outcome.state,
              reason: outcome.reason,
              differs: outcome.differs
            }
      },
      { workspaceId: worktreeId }
    )
    return toRestoreRecord(restored)
  }

  isInterrupted(loopId: string): boolean {
    return this.deps.store.listRestores(loopId).some(({ state }) => state === 'applying')
  }

  /** Undoes restores the app stopped in the middle of. Safe to call again after a failure. */
  async settleInterrupted(loopId: string): Promise<void> {
    const { store, artifacts } = this.deps
    const applying = (): StoredRestore[] =>
      store.listRestores(loopId).filter((restore) => restore.state === 'applying')
    if (!this.isInterrupted(loopId)) {
      return
    }
    const { worktreeId } = this.requireLoop(loopId)
    const { workspace } = await this.deps.targets(worktreeId)
    const root = workspace.workspacePath
    await this.deps.fence.runRestore(
      root,
      async () => {
        for (const restore of applying().toReversed()) {
          const differs = await putBackChanges(root, restore.changes, (sha256) =>
            artifacts.read(loopId, sha256)
          )
          store.rollBackRestore(loopId, restore.seq, 'Quirky stopped before it finished', differs)
        }
      },
      { workspaceId: worktreeId }
    )
  }

  /** Copies a checkpoint into a new folder of its own, which the loop's workspace never sees. */
  async export(loop: StoredLoop, seq: number): Promise<{ path: string; missing: string[] }> {
    const checkpoint = this.require(loop.id, seq)
    const recovery = await this.checkpoints.recoveryOf(loop, checkpoint)
    if (recovery.state === 'none') {
      unavailable(`Checkpoint ${seq} cannot be restored: ${recovery.reasons.join('; ')}`)
    }
    const { workspace } = await this.deps.targets(loop.worktreeId)
    const directory = join(
      this.deps.exportRoot(),
      `${loop.slug}-checkpoint-${seq}-${randomUUID().slice(0, 8)}`
    )
    await mkdir(directory, { recursive: true })
    if (checkpoint.tree && (await isTreeHeld(checkpoint.tree))) {
      await exportTree(workspace.workspacePath, checkpoint.tree.id, directory)
    }
    const missing = [
      ...(checkpoint.outputs?.skipped.map(({ path }) => path) ?? []),
      // a link from the checkpoint's own tree could otherwise lead the copy somewhere else
      ...(await writeOutputs(directory, loop.id, checkpoint.outputs, this.deps.artifacts))
    ]
    return { path: directory, missing: missing.sort() }
  }

  private requireLoop(loopId: string): StoredLoop {
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
    }
    return loop
  }

  private require(loopId: string, seq: number): StoredCheckpoint {
    return (
      this.deps.store.get(loopId, seq) ?? unavailable(`Loop ${loopId} has no checkpoint ${seq}`)
    )
  }

  private lastSettled(loopId: string): LoopAttempt | null {
    const row = this.deps.loops
      .listIterations(loopId)
      .findLast(({ endReason }) => endReason === 'settled')
    return row ? { n: row.n, attempt: row.attempt } : null
  }

  /** Where a race's worker started: nothing it wrote is in the loop's workspace before the restore. */
  private originOf(loopId: string, { scope }: StoredCheckpoint): StoredCheckpoint | null {
    if (raceOfScope(scope) === null) {
      return null
    }
    const start = this.deps.races?.startOf(scope) ?? null
    const origin = start === null ? null : this.deps.store.get(loopId, start)
    return origin ?? unavailable("The race's start is gone, so nobody can say who changed what")
  }

  private plan(
    loop: StoredLoop,
    checkpoint: StoredCheckpoint,
    workspace: LoopTargets['workspace']
  ): Promise<RestorePlan> {
    const origin = this.originOf(loop.id, checkpoint)
    return planRestore({
      loopId: loop.id,
      checkpoint,
      ...(origin ? { origin } : {}),
      steps: this.stepsSince(loop.id, origin ?? checkpoint),
      workspace,
      protectedPaths: loop.config.protectedPaths ?? [],
      tools: this.deps.tools,
      artifacts: this.deps.artifacts
    })
  }

  private stepsSince(loopId: string, checkpoint: StoredCheckpoint): WorkspaceStep[] {
    const { store } = this.deps
    const steps = store.listSteps(loopId, checkpoint.afterStep)
    if (steps.length === 0 || !store.isStepGone(loopId, checkpoint.afterStep + 1)) {
      return steps
    }
    // the part that was let go counts as one iteration nobody saw the end of
    const before = { tree: checkpoint.tree?.id ?? null, outputs: checkpoint.outputs }
    return [{ before, after: null, others: [], saved: [], only: null }, ...steps]
  }

  private choose(
    loop: StoredLoop,
    checkpoint: StoredCheckpoint,
    plan: RestorePlan,
    request: RestoreRequest
  ): { changes: NonNullable<PlannedFile['disk']>[] } | { conflict: string } {
    const pick = (files: readonly PlannedFile[]) => ({
      changes: files.flatMap(({ disk }) => (disk ? [disk] : []))
    })
    if (request.trigger === 'automatic') {
      // outputs without the source beside them would be a state nobody ever measured
      if (loop.workspaceKind === 'git' && !plan.treeUsable) {
        return { conflict: checkpoint.unsavedReason ?? TREE_NOT_COMPARED }
      }
      const contested = plan.files.filter(({ state }) =>
        request.exact ? state !== 'ready' : state === 'needs-consent' || state === 'blocked'
      )
      if (contested.length > 0) {
        return { conflict: contested.map(describe).join('; ') }
      }
      const ready = plan.files.filter(({ state }) => state === 'ready')
      return ready.length > 0
        ? pick(ready)
        : {
            conflict: 'no saved file of the loop differs, so restoring cannot bring the result back'
          }
    }
    if (planToken(this.checkpoints.referenceTo(loop, checkpoint), plan) !== request.token) {
      return { conflict: 'the files changed after the preview; preview the restore again' }
    }
    const chosen = plan.files.filter(({ path }) => request.paths.includes(path))
    const refused = chosen.filter(
      ({ state, disk }) => disk === null || (state !== 'ready' && !request.includeNotOwned)
    )
    if (refused.length > 0) {
      return { conflict: refused.map(describe).join('; ') }
    }
    return chosen.length > 0 && chosen.length === new Set(request.paths).size
      ? pick(chosen)
      : { conflict: 'name only files the preview lists' }
  }

  private async patchOf(
    workspace: LoopTargets['workspace'],
    checkpoint: StoredCheckpoint,
    plan: RestorePlan,
    files: readonly PlannedFile[]
  ): Promise<Pick<LoopRestorePreview, 'diff' | 'diffTruncated'>> {
    const outputs = new Set([
      ...(checkpoint.outputs?.files ?? []).map(({ path }) => path),
      ...(plan.now.outputs?.files ?? []).map(({ path }) => path)
    ])
    const lines = files
      .filter(({ path }) => outputs.has(path))
      .map(({ path, change }) => `Output ${path}: ${change ?? 'cannot be restored'}\n`)
    const patch =
      checkpoint.tree && plan.treeUsable && plan.now.tree
        ? await patchBetweenTrees(
            workspace.workspacePath,
            plan.now.tree,
            checkpoint.tree.id,
            files.map(({ path }) => path).filter((path) => !outputs.has(path))
          ).catch((error: unknown) => `The diff could not be made: ${errorMessage(error)}\n`)
        : ''
    const diff = `${lines.join('')}${patch}`
    return diff.length > PREVIEW_DIFF_LIMIT
      ? { diff: diff.slice(0, PREVIEW_DIFF_LIMIT), diffTruncated: true }
      : { diff, diffTruncated: false }
  }
}
