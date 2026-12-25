import { readdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { UnsavedTextGateway } from '../../shared/turn-changes-review'
import {
  applyDiskChange,
  readRevertFile,
  type DiskChange,
  type DiskFile
} from '../native-chat/turn-review/revert/revert-disk-file'
import {
  locateRevertFile,
  type RevertLocation
} from '../native-chat/turn-review/revert/revert-path-guard'
import { signFileVersion } from '../native-chat/turn-review/unsaved-text/file-version-signature'
import { errorMessage } from './loop-agent-session'
import { sha256Of, type LoopArtifactStore } from './loop-artifact-store'
import type {
  LoopCheckpointStore,
  RestoreChange,
  StoredRestore,
  WorkspaceState
} from './loop-checkpoint-store'

const REVERT_LEFTOVER = /^\.quirky-revert-[0-9a-f-]{36}(-held|-link|-ours)?$/
const DEFAULT_FILE_MODE = 0o644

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

async function recordedChange(
  loopId: string,
  change: DiskChange,
  artifacts: RestoreTransactionDeps['artifacts']
): Promise<RestoreChange> {
  const disk = await readRevertFile(change.file)
  const mode = disk.kind === 'file' ? disk.mode : 'mode' in change ? change.mode : DEFAULT_FILE_MODE
  return {
    path: pathOf(change),
    before:
      change.kind === 'create'
        ? null
        : { sha256: await artifacts.save(loopId, change.before), mode },
    after: change.kind === 'remove' ? null : { sha256: sha256Of(change.after), mode }
  }
}

/** Removes copies an interrupted write left beside a file, only where a saved copy matches them. */
async function clearLeftovers(folder: string, known: ReadonlySet<string>): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!REVERT_LEFTOVER.test(name)) {
      continue
    }
    const location = await locateRevertFile(folder, name)
    const held = location && heldBy(await readRevertFile(location))
    if (location && held && known.has(held)) {
      await rm(location.absolute, { force: true })
    }
  }
}

/** What takes `file` back to before the restore; `done` when it is there, `differs` when not ours. */
function undoOf(
  file: RevertLocation,
  disk: DiskFile,
  { before, after }: RestoreChange,
  saved: Buffer | null
): DiskChange | 'done' | 'differs' {
  const held = heldBy(disk)
  if (before === null ? disk.kind === 'missing' : held === before.sha256) {
    return 'done'
  }
  if (before && saved && disk.kind === 'missing') {
    return { kind: 'create', file, after: saved, mode: before.mode, exactMode: true }
  }
  if (disk.kind !== 'file' || after === null || held !== after.sha256) {
    return 'differs'
  }
  if (before === null) {
    return { kind: 'remove', file, before: disk.bytes, mode: disk.mode }
  }
  return saved ? { kind: 'replace', file, before: disk.bytes, after: saved } : 'differs'
}

/**
 * Puts back every file of a restore that did not finish, but only one that still holds exactly what
 * the restore wrote, or that it had moved away. Returns the files someone has changed since; those
 * are left alone, and what they held before stays in the artifact store.
 */
export async function putBackRestore(
  root: string,
  loopId: string,
  changes: readonly RestoreChange[],
  artifacts: Pick<LoopArtifactStore, 'read'>
): Promise<string[]> {
  const differs: string[] = []
  for (const change of changes.toReversed()) {
    const file = await locateRevertFile(root, change.path)
    if (!file) {
      differs.push(change.path)
      continue
    }
    const saved = change.before && (await artifacts.read(loopId, change.before.sha256))
    const undo = undoOf(file, await readRevertFile(file), change, saved)
    const result = typeof undo === 'string' ? undo : await applyDiskChange(undo).catch(() => null)
    if (result !== 'done') {
      differs.push(change.path)
    }
    const known = [change.before, change.after].flatMap((side) => side?.sha256 ?? [])
    await clearLeftovers(dirname(file.absolute), new Set(known))
  }
  return differs.sort()
}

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
      recorded.push(await recordedChange(loopId, change, deps.artifacts))
    }
    const restore = deps.store.addRestore(loopId, {
      checkpoint: args.checkpoint,
      trigger: args.trigger,
      iteration: args.iteration,
      changes: recorded,
      state: 'applying',
      reason: null,
      diff: null
    })
    const rollBack = async (reason: string, touched: number): Promise<RestoreOutcome> => {
      const written = recorded.slice(0, touched)
      const differs = await putBackRestore(root, loopId, written, deps.artifacts)
      applied.length = 0
      deps.store.rollBackRestore(loopId, restore.seq, reason, differs)
      return { state: 'rolled-back', restore, reason, differs }
    }
    for (const change of changes) {
      try {
        const result = await applyDiskChange(change)
        if (result !== 'done') {
          const why =
            typeof result === 'string'
              ? 'it changed before it could be written'
              : `it changed while it was written; what it held is kept as ${result.displaced.join(', ')}`
          return await rollBack(`${pathOf(change)}: ${why}`, applied.length)
        }
      } catch (error) {
        // a write that failed half-way may already have moved the file, so it is put back too
        return await rollBack(`${pathOf(change)}: ${errorMessage(error)}`, applied.length + 1)
      }
      applied.push(change)
    }
    const after = await args.readState()
    for (const change of changes) {
      const expected = change.kind === 'remove' ? null : sha256Of(change.after)
      const disk = await readRevertFile(change.file)
      if (expected === null ? disk.kind !== 'missing' : heldBy(disk) !== expected) {
        return await rollBack(
          `${pathOf(change)}: it changed right after it was restored`,
          applied.length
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
