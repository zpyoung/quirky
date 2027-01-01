// Writing one chosen candidate restore: hold the windows, keep a rescue copy of every file it
// replaces, store the intent before the first write, write only where each file still holds what
// the plan read, and put everything back when anything else happens. Called inside the workspace
// restore fence, with a plan made there. Nothing here touches the chat or any budget.

import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { realpath } from 'node:fs/promises'
import type {
  PiCandidateRefusal,
  PiCandidateRestoreOutcome,
  PiCandidateRestoreResult
} from '../../../../shared/pi-candidate-checkpoint'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import {
  backedUpChange,
  putBackChanges,
  sha256OfBackup,
  writeBackedUpChanges,
  type BackedUpChange
} from '../revert/backed-up-changes'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import { readRevertFile, type DiskChange } from '../revert/revert-disk-file'
import { locateRevertFile } from '../revert/revert-path-guard'
import {
  holdWindows,
  releaseWithWrites,
  windowPaths,
  type HeldWindows,
  type WindowHoldDeps
} from '../revert/window-held-files'
import {
  resultOfRestore,
  type PiCandidateCheckpointRecords,
  type StoredCandidate
} from './pi-candidate-checkpoint-records'
import type { CandidateWorkspace } from './pi-candidate-checkpoints'
import type { Plan, PlannedFile } from './pi-candidate-restore-plan'

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
/** Files a window holds unsaved text of, or might. */
const unsavedFilesOf = ({ texts, silentPaths, combinedDiffPaths }: HeldWindows): string[] => [
  ...texts.map(({ path }) => path),
  ...silentPaths,
  ...combinedDiffPaths
]
const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
  ok: false,
  reason
})

export type CandidateRestoreDeps = {
  records: PiCandidateCheckpointRecords
  owe(sessionId: string, operationId: string, paths: readonly string[]): void
  logger: WindowHoldDeps['logger']
  /** Restores this process is writing, which only look interrupted. */
  writing: Set<number>
  /** Pins the restored state as the new current candidate; failures are logged by the caller. */
  pinRestored(): Promise<void>
}

export async function applyCandidateRestore(
  deps: CandidateRestoreDeps,
  args: {
    gateway: Pick<UnsavedTextGateway, 'collect'>
    candidate: StoredCandidate
    root: string
    workspaceRoot: string | null
    plan: Plan
    selected: PlannedFile[]
    previewId: string
    operationId: string
  }
): Promise<PiCandidateRestoreResult> {
  const { gateway, candidate, workspaceRoot, plan, selected } = args
  const changes = selected.flatMap((f) => (f.disk ? [f.disk] : []))
  const nameOf = await windowPaths(workspaceRoot)
  const held = await holdWindows(
    { gateway, workspaceId: candidate.workspaceId, workspaceRoot, logger: deps.logger },
    changes.map(({ file }) => file),
    nameOf
  )
  const applied: DiskChange[] = []
  try {
    const unsaved = unsavedFilesOf(held)
    if (unsaved.length > 0) {
      deps.logger.warn('candidate restore stopped for unsaved text', {
        scope: 'pi-candidates',
        paths: unsaved
      })
      return refused('unsaved')
    }
    return await applyChanges(deps, args, changes, applied, plan, selected)
  } finally {
    await releaseWithWrites(held, [], applied, nameOf)
  }
}

async function applyChanges(
  deps: CandidateRestoreDeps,
  args: {
    candidate: StoredCandidate
    root: string
    previewId: string
    operationId: string
  },
  changes: DiskChange[],
  applied: DiskChange[],
  plan: Plan,
  selected: PlannedFile[]
): Promise<PiCandidateRestoreResult> {
  const { candidate, root, previewId, operationId } = args
  const { records, logger } = deps
  const backups = new Map<string, Buffer>()
  const recorded: BackedUpChange[] = []
  for (const change of changes) {
    recorded.push(
      await backedUpChange(change, (bytes) => {
        const name = sha256OfBackup(bytes)
        backups.set(name, bytes)
        return name
      })
    )
  }
  const selectedPaths = new Set(selected.map((f) => f.path))
  const files: PiCandidateRestoreOutcome[] = plan.files.map((file) =>
    selectedPaths.has(file.path)
      ? { path: file.path, state: 'restored' }
      : { path: file.path, state: 'left-alone' }
  )
  let id: number
  try {
    id = records.beginRestore(
      {
        sessionId: candidate.sessionId,
        operationId,
        previewId,
        candidateSeq: candidate.seq,
        workspaceId: candidate.workspaceId,
        objectiveRevision: candidate.objectiveRevision,
        folder: root,
        changes: recorded,
        files
      },
      backups
    )
  } catch (error) {
    logger.warn('storing a candidate restore before writing it failed', {
      scope: 'pi-candidates',
      error
    })
    return refused('unavailable')
  }
  deps.writing.add(id)
  try {
    const readBackup = records.readBackup(id)
    const written = await writeBackedUpChanges(root, changes, recorded, readBackup)
    if (written.state === 'put-back') {
      return putBack(deps, id, candidate.sessionId, operationId, written.path, written.why, [
        ...written.differs,
        ...written.displaced.map((held) => join(dirname(written.path), basename(held)))
      ])
    }
    applied.push(...changes)
    // the files must still hold exactly what was written, or everything goes back
    for (const change of changes) {
      const disk = await readRevertFile(change.file)
      const expected = change.kind === 'remove' ? null : sha256(change.after)
      const held = disk.kind === 'file' ? sha256(disk.bytes) : null
      if (held !== expected) {
        const differs = await putBackChanges(root, recorded, readBackup)
        return putBack(
          deps,
          id,
          candidate.sessionId,
          operationId,
          change.file.path,
          'it changed right after it was restored',
          differs
        )
      }
    }
    records.finishRestore(id)
    const paths = changes.map((c) => c.file.path)
    if (paths.length > 0) {
      deps.owe(candidate.sessionId, operationId, paths)
    }
    await deps.pinRestored().catch((error: unknown) => {
      logger.warn('pinning the restored candidate failed', { scope: 'pi-candidates', error })
    })
    return { ok: true, files }
  } finally {
    deps.writing.delete(id)
  }
}

function putBack(
  deps: CandidateRestoreDeps,
  id: number,
  sessionId: string,
  operationId: string,
  path: string,
  why: string,
  differs: string[]
): PiCandidateRestoreResult {
  deps.logger.warn('a candidate restore was put back', { scope: 'pi-candidates', path, why })
  const failure = { reason: 'write-failed' as const, path, differs: [...new Set(differs)] }
  deps.records.putBackRestore(id, failure)
  if (failure.differs.length > 0) {
    deps.owe(sessionId, operationId, failure.differs)
  }
  return {
    ok: false,
    reason: failure.reason,
    path,
    ...(failure.differs.length > 0 ? { differs: failure.differs } : {})
  }
}

export type CandidateSettleDeps = {
  records: PiCandidateCheckpointRecords
  workspace(sessionId: string): Promise<CandidateWorkspace | null>
  gateway(): Pick<UnsavedTextGateway, 'collect'> | undefined
  fence<T>(sessionId: string, folder: string, task: () => Promise<T>): Promise<T>
  owe(sessionId: string, operationId: string, paths: readonly string[]): void
  logger: WindowHoldDeps['logger']
}

/**
 * Puts one interrupted restore back, only where the folder is still provably the workspace the
 * restore was for (same workspace id, same root identity) and no editor holds unsaved text in
 * the files it would touch. Anything less leaves it `applying` for a later settle.
 */
export async function settleCandidateRestore(deps: CandidateSettleDeps, id: number): Promise<void> {
  const { records, logger } = deps
  const restore = records.applying().find((r) => r.id === id)
  if (!restore) {
    return
  }
  const defer = (why: string) =>
    logger.warn('leaving an interrupted candidate restore for a later settle', {
      scope: 'pi-candidates',
      restoreId: id,
      sessionId: restore.sessionId,
      why
    })
  const candidate = records.getCandidate(
    {
      sessionId: restore.sessionId,
      workspaceId: restore.workspaceId,
      objectiveRevision: restore.objectiveRevision
    },
    restore.candidateSeq
  )
  const gateway = deps.gateway()
  if (!candidate || !gateway) {
    defer(gateway ? 'its candidate is gone' : 'no editor gateway can vouch for the files')
    return
  }
  if (!(await stillOriginalWorkspace(deps, restore, candidate))) {
    defer('the workspace folder is no longer the one the restore was for')
    return
  }
  await deps.fence(restore.sessionId, restore.folder, async () => {
    const current = records.applying().find((r) => r.id === id)
    if (!current) {
      return
    }
    const workspace = await stillOriginalWorkspace(deps, current, candidate)
    if (!workspace) {
      defer('the workspace folder changed before the restore could be put back')
      return
    }
    const located = await Promise.all(
      current.changes.map(({ path }) => locateRevertFile(current.folder, path))
    )
    const held = await holdWindows(
      { gateway, workspaceId: workspace.id, workspaceRoot: workspace.root, logger },
      located.flatMap((location) => location ?? []),
      await windowPaths(workspace.root)
    ).catch(() => null)
    if (!held) {
      defer('the editors could not be asked')
      return
    }
    try {
      const unsaved = unsavedFilesOf(held)
      if (unsaved.length > 0) {
        defer(`an editor may hold unsaved text: ${unsaved.join(', ')}`)
        return
      }
      const differs = await putBackChanges(
        current.folder,
        current.changes,
        records.readBackup(current.id)
      )
      records.putBackRestore(current.id, { reason: 'interrupted', differs })
      if (differs.length > 0) {
        deps.owe(current.sessionId, current.operationId, differs)
      }
    } finally {
      await held.release([], [])
    }
  })
}

/** The chat's workspace while it still is the one a restore was for, by id and root identity. */
async function stillOriginalWorkspace(
  deps: CandidateSettleDeps,
  restore: { sessionId: string; workspaceId: string; folder: string },
  candidate: StoredCandidate
): Promise<CandidateWorkspace | null> {
  const workspace = await deps.workspace(restore.sessionId).catch(() => null)
  if (!workspace || workspace.id !== restore.workspaceId) {
    return null
  }
  const [folder, own] = await Promise.all([
    realpath(restore.folder).catch(() => null),
    realpath(workspace.folder).catch(() => null)
  ])
  if (!folder || folder !== own || !candidate.rootIdentity) {
    return null
  }
  const identity = await sourceRootIdentity(folder).catch(() => null)
  return identity === candidate.rootIdentity ? workspace : null
}

/** Puts back every restore still writing when Quirky stopped, newest first. Restores this
 *  process is writing are skipped: they only look interrupted. */
export async function settleInterruptedCandidateRestores(
  deps: CandidateSettleDeps & { writing: ReadonlySet<number> }
): Promise<void> {
  for (const restore of deps.records.applying().toReversed()) {
    if (!deps.writing.has(restore.id)) {
      await settleCandidateRestore(deps, restore.id).catch((error: unknown) =>
        deps.logger.warn('putting back an interrupted candidate restore failed', {
          scope: 'pi-candidates',
          restoreId: restore.id,
          error
        })
      )
    }
  }
}

/** What a request that already ran was told; null when it changed nothing, or when the stored
 *  restore belongs to another objective revision or candidate than the replay now names. */
export function candidateRestoreAnswer(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  operationId: string,
  args?: { objectiveRevision: string; candidate: number }
): PiCandidateRestoreResult | null {
  const known = records.byOperation(sessionId, operationId)
  if (!known || known.state === 'applying') {
    return null
  }
  if (
    args &&
    (known.objectiveRevision !== args.objectiveRevision || known.candidateSeq !== args.candidate)
  ) {
    return null
  }
  return resultOfRestore(known)
}
