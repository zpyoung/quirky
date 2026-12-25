import { waitForPromiseWithSignal } from '../../../shared/abort-signal-reason'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  isGitCheckpointRepository,
  resolveCheckpointGitCommonDir
} from './git-checkpoint-repo-probe'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { copyGitCheckpointRefIfUnchanged } from './git-checkpoint-restore'
import {
  BASELINE_CAPTURE_BUDGET_MS,
  type CheckpointTimeoutTracker
} from './rewind-checkpoint-budget'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

export async function saveRewindCheckpointRow(
  storage: RewindCheckpointStorage,
  logger: StructuredAgentSessionLogger,
  row: RewindCheckpointRow,
  signal?: AbortSignal
): Promise<boolean> {
  if (storage.readOnly || storage.isClosed || signal?.aborted) {
    return false
  }
  try {
    const write = storage.write({ kind: 'upsert', row })
    await (signal ? waitForPromiseWithSignal(write, signal) : write)
    return true
  } catch (error) {
    if (signal?.aborted) {
      return false
    }
    logger.warn('saving rewind checkpoint metadata failed', {
      scope: 'rewind-checkpoint-save',
      sessionId: row.sessionId,
      itemId: row.itemId,
      error
    })
    return false
  }
}

/** Capture one pre-turn git checkpoint ref and persist its metadata under the caller's signal budget. */
export async function executeRewindCheckpointCapture(input: {
  storage: RewindCheckpointStorage
  logger: StructuredAgentSessionLogger
  timeouts: CheckpointTimeoutTracker
  sessionId: string
  cwd: string
  checkpointRef: string
  lockKey: string
  baseRow: Omit<RewindCheckpointRow, 'status'>
  /** Checkpoint about to be restored over this workspace, when capturing its undo snapshot. */
  restoringRef?: string
  signal: AbortSignal
}): Promise<void> {
  const { storage, logger, timeouts, sessionId, cwd, checkpointRef, lockKey, baseRow } = input
  const saveRow = (row: RewindCheckpointRow, rowSignal?: AbortSignal) =>
    saveRewindCheckpointRow(storage, logger, row, rowSignal)
  if (input.signal.aborted) {
    throw input.signal.reason
  }
  const target: CheckpointGitTarget = {
    cwd,
    signal: input.signal,
    timeoutMs: BASELINE_CAPTURE_BUDGET_MS
  }
  if (!(await isGitCheckpointRepository(target))) {
    await saveRow({ ...baseRow, status: 'missing' }, input.signal)
    return
  }
  baseRow.gitCommonDir = await resolveCheckpointGitCommonDir(target).catch(() => null)
  // Persist capture ownership with gitCommonDir BEFORE publishing any Git ref, separate from deleting debt.
  if (!(await saveRow({ ...baseRow, status: 'capturing' }, input.signal))) {
    return
  }
  // An earlier snapshot can lack files that `restoringRef` overwrites, so undo always captures afresh.
  const latest = input.restoringRef
    ? null
    : await storage.read({ kind: 'latest-ready', sessionId, cwd }, input.signal).catch(() => null)
  if (
    latest &&
    latest.checkpointRef !== checkpointRef &&
    (await copyGitCheckpointRefIfUnchanged(target, latest.checkpointRef, checkpointRef).catch(
      () => false
    ))
  ) {
    timeouts.clear(lockKey)
    await saveRow(
      {
        ...baseRow,
        gitCommonDir: latest.gitCommonDir ?? baseRow.gitCommonDir,
        status: 'ready'
      },
      input.signal
    )
    return
  }
  const captured = await captureGitCheckpoint(target, checkpointRef, {
    restoringRef: input.restoringRef
  })
  timeouts.clear(lockKey)
  await saveRow(
    {
      ...baseRow,
      gitCommonDir: captured.gitCommonDir ?? baseRow.gitCommonDir,
      status: 'ready'
    },
    input.signal
  )
}
