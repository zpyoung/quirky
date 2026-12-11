import { realpath } from 'node:fs/promises'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session-rewind'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import { hasGitCheckpointRef, hasHeadMovedSinceCheckpoint } from './git-checkpoint-restore'
import {
  ADMISSION_CAP_ROWS_PER_SESSION,
  BASELINE_CAPTURE_BUDGET_MS,
  checkpointScopeRefPrefix,
  CheckpointTimeoutTracker,
  CLEANUP_TIMEOUT_MS,
  combineCheckpointSignals,
  isCheckpointTimeoutError,
  isWorkspaceRestoreWaitTimeoutError,
  RESTORE_MUTATION_TIMEOUT_MS,
  turnCheckpointRef,
  unavailableReasonForCheckpointStatus,
  workspaceLockKey,
  WorkspaceLockMap,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome,
  type WorkspaceScope
} from './rewind-checkpoint-budget'
import {
  executeRewindCheckpointCapture,
  saveRewindCheckpointRow
} from './rewind-checkpoint-capture-transaction'
import { RewindCheckpointCleaner } from './rewind-checkpoint-cleaner'
import { executeRewindCheckpointRestore } from './rewind-checkpoint-restore-transaction'
import { rewindUndoItemId } from './rewind-checkpoint-schema'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

export {
  checkpointScopeRefPrefix,
  turnCheckpointRef,
  type RewindCheckpointWorkspaceBusyCheck,
  type RewindFileRestoreOutcome
}

export type RewindFileUndoOptions = {
  operationId?: string
  expectedDirectory?: string
  commit?: () => Promise<void>
}

export class RewindCheckpointService {
  private readonly workspaceLocks = new WorkspaceLockMap()
  private readonly timeouts = new CheckpointTimeoutTracker()
  private readonly cleaner: RewindCheckpointCleaner

  constructor(
    readonly storage: RewindCheckpointStorage,
    private readonly logger: StructuredAgentSessionLogger,
    private readonly now: () => number = () => Date.now()
  ) {
    this.cleaner = new RewindCheckpointCleaner(storage, this.workspaceLocks, logger, now)
  }

  private saveRow(row: RewindCheckpointRow, signal?: AbortSignal): Promise<boolean> {
    return saveRewindCheckpointRow(this.storage, this.logger, row, signal)
  }

  /** Wait for any overlapping active file restore, then capture a pre-turn baseline under a 5 s budget. */
  async captureTurnBaseline(input: {
    sessionId: string
    itemId: string
    cwd: string
    workspaceId?: string
    signal?: AbortSignal
  }): Promise<void> {
    const { sessionId, itemId, cwd, workspaceId, signal } = input
    if (signal?.aborted) {
      return
    }
    let resolvedScope: WorkspaceScope | null = null
    const recordResolvedScope = (scope: WorkspaceScope): void => {
      resolvedScope ??= scope
    }
    await this.waitForWorkspaceRestore(cwd, signal, sessionId, workspaceId, {
      onScope: recordResolvedScope
    })
    if (this.storage.readOnly || this.storage.isClosed || signal?.aborted) {
      return
    }
    const budget = combineCheckpointSignals(signal, BASELINE_CAPTURE_BUDGET_MS)
    const checkpointRef = turnCheckpointRef(sessionId, itemId)
    const lockKey = workspaceLockKey(cwd)
    const now = this.now()
    let fenceTimedOut = false
    const baseRow: Omit<RewindCheckpointRow, 'status'> = {
      sessionId,
      itemId,
      checkpointRef,
      cwd,
      gitCommonDir: null,
      capturedAt: now
    }
    try {
      const existingCount = await this.storage
        .read({ kind: 'count-session', sessionId }, budget.signal)
        .catch(() => 0)
      if (budget.signal.aborted) {
        return
      }
      if (existingCount >= ADMISSION_CAP_ROWS_PER_SESSION) {
        this.cleaner.scheduleExcessPrune(sessionId)
        return
      }
      if (this.timeouts.shouldSkip(lockKey, now)) {
        this.logger.warn('skipping rewind baseline after repeated capture timeouts', {
          scope: 'rewind-checkpoint-capture',
          sessionId,
          cwd
        })
        void this.saveRow({ ...baseRow, status: 'error' }).finally(() =>
          this.cleaner.scheduleExcessPrune(sessionId)
        )
        return
      }
      await this.workspaceLocks.run(
        cwd,
        () =>
          executeRewindCheckpointCapture({
            storage: this.storage,
            logger: this.logger,
            timeouts: this.timeouts,
            sessionId,
            cwd,
            checkpointRef,
            lockKey,
            baseRow,
            signal: budget.signal
          }),
        budget.signal,
        {
          scope: resolvedScope,
          onScope: recordResolvedScope
        }
      )
      this.cleaner.scheduleExcessPrune(sessionId)
    } catch (error) {
      if (signal?.aborted) {
        return
      }
      let blockedByRestore = false
      if (budget.timedOut()) {
        try {
          blockedByRestore = await this.workspaceLocks.hasOverlappingActiveRestore(cwd, sessionId, {
            signal,
            workspaceId,
            scope: resolvedScope,
            onScope: recordResolvedScope
          })
        } catch (fenceError) {
          if (isWorkspaceRestoreWaitTimeoutError(fenceError)) {
            fenceTimedOut = true
            this.logger.warn('blocking send while file rewind restore fence wait timed out', {
              scope: 'rewind-checkpoint-restore-fence',
              sessionId,
              itemId,
              cwd,
              error: fenceError
            })
          }
          throw fenceError
        }
        if (signal?.aborted) {
          return
        }
      }
      if (!blockedByRestore) {
        if (budget.timedOut() || isCheckpointTimeoutError(error)) {
          this.timeouts.noteTimeout(lockKey, this.now())
        } else {
          this.timeouts.clear(lockKey)
        }
      }
      this.logger.warn('capturing pre-turn rewind checkpoint failed', {
        scope: 'rewind-checkpoint-capture',
        sessionId,
        itemId,
        timedOut: budget.timedOut(),
        error
      })
      // Never block prompt delivery past the capture budget waiting on bulk SQLite writes.
      void this.saveRow({ ...baseRow, status: 'error' }).finally(() =>
        this.cleaner.scheduleExcessPrune(sessionId)
      )
    } finally {
      budget.cleanup()
      // Re-fence on every non-aborted exit (cap, backoff, timeout, or capture) against restores started mid-flight.
      if (!signal?.aborted && !fenceTimedOut) {
        await this.waitForWorkspaceRestore(cwd, signal, sessionId, workspaceId, {
          scope: resolvedScope
        })
      }
    }
  }

  /** Read-only check called when the rewind dialog opens; honors `signal` to stop abandoned work. */
  async checkRewindCheckpoint(input: {
    sessionId: string
    itemId: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
    signal?: AbortSignal
  }): Promise<AgentSessionRewindCheckpointAvailability> {
    if (this.storage.isClosed || input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const row = await this.storage
      .read({ kind: 'lookup', sessionId: input.sessionId, itemId: input.itemId }, input.signal)
      .catch(() => null)
    if (input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    if (!row) {
      return { canRestoreFiles: false, reason: 'no-checkpoint' }
    }
    if (row.status !== 'ready') {
      return { canRestoreFiles: false, reason: unavailableReasonForCheckpointStatus(row.status) }
    }
    if (await input.isWorkspaceBusy(row.cwd, input.sessionId, input.signal)) {
      return { canRestoreFiles: false, reason: 'workspace-busy' }
    }
    if (input.signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const target = {
      cwd: row.cwd,
      ...(input.signal ? { signal: input.signal } : {}),
      timeoutMs: CLEANUP_TIMEOUT_MS
    }
    if (!(await hasGitCheckpointRef(target, row.checkpointRef).catch(() => false))) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const headMoved = await hasHeadMovedSinceCheckpoint(target, row.checkpointRef).catch(() => null)
    return headMoved === false
      ? { canRestoreFiles: true }
      : { canRestoreFiles: false, reason: headMoved ? 'head-moved' : 'checkpoint-unavailable' }
  }

  hasActiveRestore = (excludingSessionId?: string) =>
    this.workspaceLocks.hasActiveRestore(excludingSessionId)

  waitForWorkspaceRestore: WorkspaceLockMap['waitForActiveRestore'] = async (...args) => {
    try {
      await this.workspaceLocks.waitForActiveRestore(...args)
    } catch (error) {
      if (isWorkspaceRestoreWaitTimeoutError(error)) {
        this.logger.warn('blocking send while file rewind restore fence wait timed out', {
          scope: 'rewind-checkpoint-restore-fence',
          cwd: args[0],
          sessionId: args[2],
          workspaceId: args[3],
          error
        })
      }
      throw error
    }
  }

  /** Restore disk to `itemId`'s checkpoint under the workspace lock, rolling back on error. The
   *  workspace is snapshotted first, under the rewind's operation id, so the rewind can be undone. */
  async restoreForRewind(input: {
    sessionId: string
    itemId: string
    operationId: string
    workspaceId?: string
    expectedDirectory?: string
    isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  }): Promise<RewindFileRestoreOutcome> {
    const row = await this.readyRow(input.sessionId, input.itemId)
    if (!row) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    return this.workspaceLocks.runRestore(
      row.cwd,
      async () => {
        if (input.expectedDirectory !== undefined) {
          const current = await this.readyRow(input.sessionId, input.itemId)
          if (
            !current ||
            current.cwd !== row.cwd ||
            current.capturedAt !== row.capturedAt ||
            (await realpath(current.cwd).catch(() => null)) !== input.expectedDirectory
          ) {
            return { ok: false, reason: 'checkpoint-unavailable' }
          }
        }
        const undoItemId = rewindUndoItemId(input.operationId)
        let captured = false
        const outcome = await executeRewindCheckpointRestore({
          ...input,
          row,
          logger: this.logger,
          captureUndo: async () => {
            captured = await this.captureRewindUndo(input.sessionId, undoItemId, row.cwd)
            return captured
          }
        })
        if (!outcome.ok && captured) {
          await this.updateUndoStatus(input.sessionId, undoItemId, 'ready', 'stale')
        }
        return outcome
      },
      this.restoreOwner(input)
    )
  }

  async readUndoDirectory(sessionId: string, operationId: string): Promise<string | null> {
    const row = await this.findRewindUndo(sessionId, operationId)
    return row?.status === 'ready' || row?.status === 'restored'
      ? realpath(row.cwd).catch(() => null)
      : null
  }

  /** Legacy Undo is one-shot; exact combined Undo can commit after that snapshot was applied. */
  async undoRewindFiles(
    input: {
      sessionId: string
      workspaceId?: string
      isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
    },
    options?: RewindFileUndoOptions
  ): Promise<RewindFileRestoreOutcome> {
    const { sessionId } = input
    const { operationId, commit } = options ?? {}
    const row = await this.findRewindUndo(sessionId, operationId)
    if (!row) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    return this.workspaceLocks.runRestore(
      row.cwd,
      async (): Promise<RewindFileRestoreOutcome> => {
        const current = await this.findRewindUndo(sessionId, operationId)
        if (
          !current ||
          current.itemId !== row.itemId ||
          current.cwd !== row.cwd ||
          (options?.expectedDirectory !== undefined &&
            (await realpath(current.cwd).catch(() => null)) !== options.expectedDirectory) ||
          (current.status !== 'ready' &&
            !(current.status === 'restored' && operationId !== undefined && commit))
        ) {
          return { ok: false, reason: 'checkpoint-unavailable' }
        }
        const outcome = await executeRewindCheckpointRestore({
          ...input,
          itemId: current.itemId,
          operationId: `undo-${current.itemId}`,
          row: current,
          logger: this.logger,
          commit:
            commit ??
            (async () => {
              if (!(await this.updateUndoStatus(sessionId, current.itemId, 'ready', 'restored'))) {
                throw new Error('could not mark rewind files as restored')
              }
            })
        })
        if (outcome.ok && commit) {
          // The journal commit may already have scheduled the snapshot for deletion.
          await this.updateUndoStatus(sessionId, current.itemId, current.status, 'used')
        }
        return outcome
      },
      this.restoreOwner(input)
    )
  }

  private findRewindUndo(
    sessionId: string,
    operationId?: string
  ): Promise<RewindCheckpointRow | null> {
    if (this.storage.isClosed) {
      return Promise.resolve(null)
    }
    return (
      operationId === undefined
        ? this.storage.read({ kind: 'latest-rewind-undo', sessionId })
        : this.storage.read({ kind: 'lookup', sessionId, itemId: rewindUndoItemId(operationId) })
    ).catch(() => null)
  }

  private async updateUndoStatus(
    sessionId: string,
    itemId: string,
    from: 'ready' | 'restored',
    to: 'restored' | 'used' | 'stale'
  ): Promise<boolean> {
    try {
      return await this.storage.write({ kind: 'update-status', sessionId, itemId, from, to })
    } catch (error) {
      this.logger.warn('updating rewind undo snapshot status failed', {
        scope: 'rewind-checkpoint-undo',
        sessionId,
        itemId,
        error
      })
      return false
    }
  }

  private async readyRow(sessionId: string, itemId: string): Promise<RewindCheckpointRow | null> {
    if (this.storage.isClosed) {
      return null
    }
    const row = await this.storage.read({ kind: 'lookup', sessionId, itemId }).catch(() => null)
    return row?.status === 'ready' ? row : null
  }

  private restoreOwner(input: { sessionId: string; workspaceId?: string }) {
    return {
      sessionId: input.sessionId,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {})
    }
  }

  /** Snapshots the workspace under the restore's lock and budget. */
  private async captureRewindUndo(
    sessionId: string,
    itemId: string,
    cwd: string
  ): Promise<boolean> {
    const checkpointRef = turnCheckpointRef(sessionId, itemId)
    const budget = combineCheckpointSignals(undefined, RESTORE_MUTATION_TIMEOUT_MS)
    try {
      const latest = await this.storage.read(
        { kind: 'latest-rewind-undo', sessionId },
        budget.signal
      )
      const now = this.now()
      await executeRewindCheckpointCapture({
        storage: this.storage,
        logger: this.logger,
        timeouts: this.timeouts,
        sessionId,
        cwd,
        checkpointRef,
        lockKey: workspaceLockKey(cwd),
        baseRow: {
          sessionId,
          itemId,
          checkpointRef,
          cwd,
          gitCommonDir: null,
          capturedAt: latest ? Math.max(now, latest.capturedAt + 1) : now
        },
        signal: budget.signal
      })
    } catch (error) {
      this.logger.warn('capturing the rewind undo snapshot failed', {
        scope: 'rewind-checkpoint-undo',
        sessionId,
        error
      })
      return false
    } finally {
      budget.cleanup()
    }
    return (await this.readyRow(sessionId, itemId)) !== null
  }

  pruneAfterRewind = (sessionId: string, removedItemIds: readonly string[]) =>
    this.cleaner.pruneAfterRewind(sessionId, removedItemIds)

  deleteSessionCheckpoints = (sessionId: string) => this.cleaner.deleteSessionCheckpoints(sessionId)

  drainDeletingCheckpoints = () => this.cleaner.drainDeletingCheckpoints()
}
