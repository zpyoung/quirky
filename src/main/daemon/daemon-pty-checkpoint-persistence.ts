import { buildDurableCheckpointSnapshot } from './daemon-durable-history-snapshot'
import { DaemonPtyCheckpointScheduler } from './daemon-pty-checkpoint-scheduler'
import type { SnapshotCheckpointResult } from './daemon-pty-runtime-state'
import type { GetSnapshotResult, TakePendingOutputRequest, TakePendingOutputResult } from './types'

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
      return await this.writeFullCheckpoint(sessionId, opts)
    }
    const take = await this.requestPendingOutput({ sessionId })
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
      return await this.replaceLogWithFullCheckpoint(sessionId, take)
    }
    return 'done'
  }

  private async requestPendingOutput(
    payload: TakePendingOutputRequest['payload']
  ): Promise<TakePendingOutputResult | null> {
    try {
      return await this.client.request<TakePendingOutputResult | null>('takePendingOutput', payload)
    } catch (error) {
      const { sessionId } = payload
      // Why: the daemon drains before replying, so a lost reply may leave a hole that further appends would make unreadable.
      if (this.activeSessionIds.has(sessionId)) {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        this.sessionsNeedingContinuityCheckpoint.add(sessionId)
        this.lastFullCheckpointAt.delete(sessionId)
      }
      throw error
    }
  }

  private async replaceLogWithFullCheckpoint(
    sessionId: string,
    unloggedTake: TakePendingOutputResult
  ): Promise<'done' | 'deferred'> {
    // Why: the daemon already dropped this batch and disk lacks it, so the next checkpoint must account for it.
    this.unloggedTakes.set(sessionId, unloggedTake)
    this.sessionsNeedingFullCheckpoint.add(sessionId)
    return await this.writeFullCheckpoint(sessionId, { final: false, teardown: false })
  }

  private async writeFullCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ): Promise<'done' | 'deferred'> {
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

  protected async takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: {
      teardown: boolean
      forceLiveSnapshot?: boolean
      requireContinuityProof?: boolean
    }
  ): Promise<SnapshotCheckpointResult> {
    const take = await this.requestPendingOutput({
      sessionId,
      includeSnapshot: true,
      teardownSnapshot: opts.teardown
    })
    if (take?.snapshot && this.historyManager) {
      const unlogged = this.unloggedTakes.get(sessionId)
      const firstUnloggedSeq = unlogged?.seq ?? take.seq
      const recordsLost =
        take.overflowed ||
        (unlogged !== undefined && (unlogged.overflowed || unlogged.seq !== take.seq - 1))
      // Why require drainedRecords: an older daemon still empties the pending
      // queue on includeSnapshot but omits the field. Treating absence as []
      // would compact stale disk history and reset the log.
      // Why drained only: a teardown take's records repeat held bytes Session.prepareForFinalSnapshot
      // already emitted, so they are in drainedRecords and the live snapshot too.
      const durable =
        take.drainedRecords === undefined || opts.forceLiveSnapshot === true || recordsLost
          ? take.snapshot
          : await this.buildDurableHistorySnapshot(
              sessionId,
              take.snapshot,
              [...(unlogged?.records ?? []), ...take.drainedRecords],
              {
                isFirstTake: firstUnloggedSeq === 1,
                ...(opts.requireContinuityProof === true || unlogged !== undefined
                  ? { requiredPreviousPendingOutputSeq: firstUnloggedSeq - 1 }
                  : {})
              }
            )
      const sleepCwd = opts.teardown ? this.sleepShellCwds.get(sessionId) : undefined
      const snapshot = sleepCwd ? { ...durable, cwd: sleepCwd } : durable
      const checkpoint = await this.historyManager.checkpoint(sessionId, snapshot, {
        pendingOutputSeq: take.seq
      })
      // Why not before: if this throws, the kept batch's seq tells the next take whether records went missing.
      this.unloggedTakes.delete(sessionId)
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
    this.unloggedTakes.delete(sessionId)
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
      // Why a first take needs no proof: nothing was drained before it, so its records are complete.
      if (
        !opts.isFirstTake &&
        (!restoreInfo ||
          (opts.requiredPreviousPendingOutputSeq !== undefined &&
            restoreInfo.pendingOutputSeq !== opts.requiredPreviousPendingOutputSeq))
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
