import { buildDurableCheckpointSnapshot } from './daemon-durable-history-snapshot'
import { DaemonPtyCheckpointScheduler } from './daemon-pty-checkpoint-scheduler'
import type { SnapshotCheckpointResult } from './daemon-pty-runtime-state'
import type { GetSnapshotResult, TakePendingOutputResult } from './types'

export abstract class DaemonPtyCheckpointPersistence extends DaemonPtyCheckpointScheduler {
  // Why 'deferred' exists: a full snapshot inside the cooldown is postponed and the session stays dirty for retry;
  // skipping append meanwhile keeps the on-disk log a consistent (stale) prefix instead of punching a hole.
  protected async writeSessionCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ): Promise<'done' | 'deferred'> {
    if (!this.supportsIncrementalCheckpoints) {
      const result = await this.client.request<GetSnapshotResult>('getSnapshot', { sessionId })
      if (result.snapshot && this.historyManager) {
        const checkpoint = await this.historyManager.checkpoint(sessionId, result.snapshot)
        return checkpoint === 'retryable' ? 'deferred' : 'done'
      }
      return 'done'
    }
    if (opts.final || this.sessionsNeedingFullCheckpoint.has(sessionId)) {
      if (!opts.final && this.isFullCheckpointCoolingDown(sessionId)) {
        return 'deferred'
      }
      // Why take-with-snapshot not plain getSnapshot: it clears pending records in the same turn as the serialize,
      // so a warm reattach won't re-append records the checkpoint already contains (double-replay on cold restore).
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: opts.teardown,
        forceLiveSnapshot: this.sessionsNeedingLiveCheckpoint.has(sessionId),
        requireContinuityProof: this.sessionsNeedingContinuityCheckpoint.has(sessionId)
      })
      if (checkpoint.checkpoint === 'retryable') {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        return 'deferred'
      }
      this.sessionsNeedingFullCheckpoint.delete(sessionId)
      this.sessionsNeedingLiveCheckpoint.delete(sessionId)
      this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
      return 'done'
    }
    const take = await this.client.request<TakePendingOutputResult | null>('takePendingOutput', {
      sessionId
    })
    if (!take) {
      return 'done'
    }
    if (take.overflowed) {
      // Why: overflow dropped records (log has a hole); only a full snapshot can re-anchor it.
      return await this.replaceLogWithFullCheckpoint(sessionId, take)
    }
    if (take.records.length === 0) {
      return 'done'
    }
    if (!this.historyManager) {
      return 'done'
    }
    const appendResult = await this.historyManager.appendIncrements(
      sessionId,
      take.seq,
      take.records
    )
    if (appendResult === 'needs-checkpoint') {
      // Why dropping take.records is lossless: applied to the emulator before the take, so the snapshot below contains them.
      return await this.replaceLogWithFullCheckpoint(sessionId, take)
    }
    return 'done'
  }

  private async replaceLogWithFullCheckpoint(
    sessionId: string,
    take: TakePendingOutputResult
  ): Promise<'done' | 'deferred'> {
    if (this.isFullCheckpointCoolingDown(sessionId)) {
      // Why: the daemon already dropped this batch and disk lacks it, so the postponed checkpoint must account for it.
      this.deferredCheckpointTakes.set(sessionId, take)
      this.sessionsNeedingFullCheckpoint.add(sessionId)
      return 'deferred'
    }
    const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
      teardown: false,
      forceLiveSnapshot: true
    })
    if (checkpoint.checkpoint === 'retryable') {
      this.sessionsNeedingFullCheckpoint.add(sessionId)
      return 'deferred'
    }
    return 'done'
  }

  protected async takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: {
      teardown: boolean
      forceLiveSnapshot?: boolean
      requireContinuityProof?: boolean
    }
  ): Promise<SnapshotCheckpointResult> {
    const take = await this.client.request<TakePendingOutputResult | null>('takePendingOutput', {
      sessionId,
      includeSnapshot: true,
      teardownSnapshot: opts.teardown
    })
    const deferredTake = this.deferredCheckpointTakes.get(sessionId)
    this.deferredCheckpointTakes.delete(sessionId)
    if (take?.snapshot && this.historyManager) {
      // Why require drainedRecords: an older daemon still empties the pending
      // queue on includeSnapshot but omits the field. Treating absence as []
      // would compact stale disk history and reset the log.
      // Why drained only: a teardown take's records repeat held bytes Session.prepareForFinalSnapshot
      // already emitted, so they are in drainedRecords and the live snapshot too.
      // Why not at seq 1: a respawned daemon restarts the sequence from what disk held, without the deferred batch.
      const carried = take.seq === 1 ? undefined : deferredTake
      const hasUnrecoverableGap =
        take.overflowed ||
        (carried !== undefined && (carried.overflowed || carried.seq !== take.seq - 1))
      const firstSeq = carried?.seq ?? take.seq
      const durable =
        take.drainedRecords === undefined || opts.forceLiveSnapshot === true || hasUnrecoverableGap
          ? take.snapshot
          : await this.buildDurableHistorySnapshot(
              sessionId,
              take.snapshot,
              [...(carried?.records ?? []), ...take.drainedRecords],
              {
                isFirstTake: firstSeq === 1,
                ...(opts.requireContinuityProof === true
                  ? { requiredPreviousPendingOutputSeq: firstSeq - 1 }
                  : {})
              }
            )
      const sleepCwd = opts.teardown ? this.sleepShellCwds.get(sessionId) : undefined
      const snapshot = sleepCwd ? { ...durable, cwd: sleepCwd } : durable
      const checkpoint = await this.historyManager.checkpoint(sessionId, snapshot, {
        pendingOutputSeq: take.seq
      })
      if (checkpoint === 'retryable') {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        this.sessionsNeedingLiveCheckpoint.add(sessionId)
        this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
        this.markSessionDirty(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      if (checkpoint === 'unavailable') {
        this.sessionsNeedingFullCheckpoint.delete(sessionId)
        this.sessionsNeedingLiveCheckpoint.delete(sessionId)
        this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      this.lastFullCheckpointAt.set(sessionId, Date.now())
      this.sessionsNeedingLiveCheckpoint.delete(sessionId)
      this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
      return { checkpoint: 'committed', snapshot }
    }
    this.sessionsNeedingFullCheckpoint.delete(sessionId)
    this.sessionsNeedingLiveCheckpoint.delete(sessionId)
    this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
    return { checkpoint: 'unavailable', snapshot: take?.snapshot ?? null }
  }

  protected async buildDurableHistorySnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<TakePendingOutputResult['snapshot']>,
    pendingRecords: TakePendingOutputResult['records'],
    opts: {
      isFirstTake: boolean
      requiredPreviousPendingOutputSeq?: number
    }
  ): Promise<NonNullable<TakePendingOutputResult['snapshot']>> {
    if (!this.historyReader) {
      return liveSnapshot
    }
    try {
      const restoreInfo = await this.historyReader.detectColdRestore(sessionId, {
        ignoreCleanEnd: true
      })
      if (
        (!restoreInfo && !opts.isFirstTake) ||
        (opts.requiredPreviousPendingOutputSeq !== undefined &&
          restoreInfo?.pendingOutputSeq !== opts.requiredPreviousPendingOutputSeq)
      ) {
        console.warn('[history] durable continuity unproven; using live snapshot:', sessionId)
        return liveSnapshot
      }
      return await buildDurableCheckpointSnapshot({
        liveSnapshot,
        restoreInfo,
        pendingRecords,
        isFirstTake: opts.isFirstTake
      })
    } catch (error) {
      console.warn('[history] durable history rebuild failed:', sessionId, error)
      return liveSnapshot
    }
  }
}
