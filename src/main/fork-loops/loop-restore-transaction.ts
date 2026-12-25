import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { UnsavedTextGateway } from '../../shared/turn-changes-review'
import {
  backedUpChange,
  putBackChanges,
  writeBackedUpChanges
} from '../native-chat/turn-review/revert/backed-up-changes'
import {
  readRevertFile,
  type DiskChange,
  type DiskFile
} from '../native-chat/turn-review/revert/revert-disk-file'
import { signFileVersion } from '../native-chat/turn-review/unsaved-text/file-version-signature'
import { sha256Of, type LoopArtifactStore } from './loop-artifact-store'
import type {
  LoopCheckpointStore,
  RestoreChange,
  StoredRestore,
  WorkspaceState
} from './loop-checkpoint-store'

export type RestoreTransactionDeps = {
  store: Pick<LoopCheckpointStore, 'addRestore' | 'finishRestore' | 'rollBackRestore'>
  artifacts: Pick<LoopArtifactStore, 'save' | 'read'>
  /** Asks the windows for text nobody saved. Absent where no window can be open. */
  unsavedText?: Pick<UnsavedTextGateway, 'collect'>
}

export type RestoreOutcome =
  | { state: 'applied'; restore: StoredRestore }
  | { state: 'conflict'; reason: string }
  | { state: 'rolled-back'; restore: StoredRestore; reason: string; differs: string[] }

const heldBy = (file: DiskFile): string | null =>
  file.kind === 'file' ? sha256Of(file.bytes) : null

const pathOf = (change: DiskChange): string => change.file.path

/**
 * Writes the chosen changes. Call it inside the workspace restore fence, with a plan made there. The
 * intent and a copy of every file it replaces are saved first; each write then happens only where
 * the file still holds what the plan read. Anything else puts every file back.
 */
export async function applyRestore(
  deps: RestoreTransactionDeps,
  args: {
    loopId: string
    workspaceId: string
    root: string
    checkpoint: number
    trigger: StoredRestore['trigger']
    iteration: LoopAttempt | null
    changes: readonly DiskChange[]
    now: WorkspaceState
    readState(): Promise<WorkspaceState>
    exploredThrough: number
  }
): Promise<RestoreOutcome> {
  const { loopId, changes, root } = args
  const paths = changes.map(pathOf)
  const collected = await deps.unsavedText?.collect({ workspaceId: args.workspaceId, paths })
  const applied: DiskChange[] = []
  try {
    const unsaved = [
      ...(collected?.texts.map(({ path }) => path) ?? []),
      ...(collected?.silentPaths ?? []),
      ...(collected?.combinedDiffPaths ?? [])
    ]
    if (unsaved.length > 0) {
      return {
        state: 'conflict',
        reason: `an open editor may hold unsaved text: ${[...new Set(unsaved)].join(', ')}`
      }
    }
    const recorded: RestoreChange[] = []
    for (const change of changes) {
      recorded.push(await backedUpChange(change, (bytes) => deps.artifacts.save(loopId, bytes)))
    }
    const readBackup = (sha256: string) => deps.artifacts.read(loopId, sha256)
    const restore = deps.store.addRestore(loopId, {
      checkpoint: args.checkpoint,
      trigger: args.trigger,
      iteration: args.iteration,
      changes: recorded,
      state: 'applying',
      reason: null,
      diff: null
    })
    const rolledBack = (reason: string, differs: string[]): RestoreOutcome => {
      applied.length = 0
      deps.store.rollBackRestore(loopId, restore.seq, reason, differs)
      return { state: 'rolled-back', restore, reason, differs }
    }
    const written = await writeBackedUpChanges(root, changes, recorded, readBackup)
    if (written.state === 'put-back') {
      return rolledBack(`${written.path}: ${written.why}`, written.differs)
    }
    applied.push(...changes)
    const after = await args.readState()
    for (const change of changes) {
      const expected = change.kind === 'remove' ? null : sha256Of(change.after)
      const disk = await readRevertFile(change.file)
      if (expected === null ? disk.kind !== 'missing' : heldBy(disk) !== expected) {
        return rolledBack(
          `${pathOf(change)}: it changed right after it was restored`,
          await putBackChanges(root, recorded, readBackup)
        )
      }
    }
    deps.store.finishRestore(
      loopId,
      restore.seq,
      { before: args.now, after, others: [], saved: [], only: paths },
      args.exploredThrough
    )
    return { state: 'applied', restore: { ...restore, state: 'applied' } }
  } finally {
    await collected
      ?.release(
        [],
        applied.map((change) => ({
          path: pathOf(change),
          before: change.kind === 'create' ? null : signFileVersion(change.before),
          after: change.kind === 'remove' ? null : signFileVersion(change.after)
        }))
      )
      .catch(() => undefined)
  }
}
