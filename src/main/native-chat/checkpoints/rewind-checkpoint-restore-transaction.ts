import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { AgentSessionRewindReason } from '../../../shared/agent-session-rewind'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import { isGitIndexLockedError, type CheckpointGitTarget } from './git-checkpoint-env'
import { resolveLocalGitCommonDir } from './git-checkpoint-repo-probe'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { UndoSnapshotIncompleteError } from './git-checkpoint-undo-coverage'
import {
  hasGitCheckpointRef,
  hasHeadMovedSinceCheckpoint,
  restoreGitCheckpoint
} from './git-checkpoint-restore'
import {
  RESTORE_MUTATION_TIMEOUT_MS,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome
} from './rewind-checkpoint-budget'
import type { RewindCheckpointRow } from './rewind-checkpoint-storage'

async function resolveSameDeviceBackupRoot(row: RewindCheckpointRow): Promise<string> {
  const localCommon = await resolveLocalGitCommonDir(row.cwd)
  const candidates = [localCommon, row.gitCommonDir, tmpdir()].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  )
  try {
    const cwdDev = (await stat(row.cwd, { bigint: true })).dev
    for (const candidate of candidates) {
      try {
        if ((await stat(candidate, { bigint: true })).dev === cwdDev) {
          return candidate
        }
      } catch {
        // Try next candidate.
      }
    }
  } catch {
    // Fall through to first candidate.
  }
  return candidates[0] ?? tmpdir()
}

/** Restore with a raw rollback backup (never touching `.git/index`), held until `commit` succeeds. */
export async function executeRewindCheckpointRestore(input: {
  sessionId: string
  itemId: string
  operationId: string
  row: RewindCheckpointRow
  isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  logger: StructuredAgentSessionLogger
  /** The ref `captureUndo` writes. */
  undoRef?: string
  captureUndo?: () => Promise<boolean>
  commit?: () => Promise<void>
}): Promise<RewindFileRestoreOutcome> {
  const { row, logger } = input
  let backup: RawWorkspaceBackup | null = null
  let committing = false
  try {
    if (row.status !== 'restored') {
      if (await input.isWorkspaceBusy(row.cwd, input.sessionId)) {
        return { ok: false, reason: 'workspace-busy' }
      }
      const target: CheckpointGitTarget = {
        cwd: row.cwd,
        timeoutMs: RESTORE_MUTATION_TIMEOUT_MS
      }
      if (!(await hasGitCheckpointRef(target, row.checkpointRef).catch(() => false))) {
        return { ok: false, reason: 'checkpoint-unavailable' }
      }
      const headMoved = await hasHeadMovedSinceCheckpoint(target, row.checkpointRef).catch(
        () => null
      )
      if (headMoved !== false) {
        return { ok: false, reason: headMoved ? 'head-moved' : 'checkpoint-unavailable' }
      }
      if (input.captureUndo && !(await input.captureUndo())) {
        return { ok: false, reason: 'undo-unavailable' }
      }
      backup = await RawWorkspaceBackup.create(
        await resolveSameDeviceBackupRoot(row),
        input.operationId
      )
      const restored = await restoreGitCheckpoint(target, row.checkpointRef, {
        backup,
        ...(input.undoRef ? { undoRef: input.undoRef } : {})
      })
      if (!restored) {
        throw new Error('checkpoint ref became unavailable during restore')
      }
    }
    committing = true
    await input.commit?.()
    await backup?.cleanup()
    return { ok: true }
  } catch (error) {
    let reason: AgentSessionRewindReason = 'file-restore-failed'
    if (error instanceof UndoSnapshotIncompleteError) {
      reason = 'undo-unavailable'
    } else if (!committing && isGitIndexLockedError(error)) {
      reason = 'git-index-locked'
    }
    logger.warn('restoring rewind checkpoint failed', {
      scope: 'rewind-checkpoint-restore',
      sessionId: input.sessionId,
      itemId: input.itemId,
      error
    })
    let rollbackIncomplete = false
    if (backup) {
      const outcome = await backup.rollback()
      if (outcome.failed === 0) {
        await backup.cleanup()
      } else {
        rollbackIncomplete = true
        // Keep the raw backup directory on disk as the only copy of the user's pre-rewind files.
        logger.warn('failed to roll back workspace after rewind failure; raw backup kept', {
          scope: 'rewind-checkpoint-rollback',
          sessionId: input.sessionId,
          cwd: row.cwd,
          backupDir: backup.backupDir,
          failedEntries: outcome.failed,
          error: outcome.errors[0]
        })
      }
    }
    return rollbackIncomplete
      ? { ok: false, reason, rollbackIncomplete: true }
      : { ok: false, reason }
  }
}
