import { coldRestorePayloadFromInfo, type ColdRestorePayload } from './cold-restore-payload-cache'
import { UNVERIFIED_PROCESS_EXIT_CODE } from '../../shared/terminal-exit-cause'
import { isUnknownRequestTypeError } from './daemon-endpoint-errors'
import { GET_SIZE_PROTOCOL_VERSION } from './daemon-protocol-version'
import { readDaemonAppliedPtySize, type DaemonAppliedPtySize } from './daemon-pty-applied-size'
import { FinalCheckpointWaitExpiredError } from './daemon-pty-lifecycle-errors'
import { DaemonPtySessionInput } from './daemon-pty-session-input'
import { remainingDaemonRequestTimeoutMs, teardownReadBudgetMs } from './daemon-request-deadline'
import type { ColdRestoreInfo } from './history-reader'
import { SessionNotFoundError, type ListSessionsResult } from './types'
import type { PtySpawnResult } from '../providers/pty-provider-contract'

export const LIVENESS_PROBE_TIMEOUT_MS = 2_000

const MAX_TOMBSTONES = 1000
// A busy daemon must not eat the final checkpoint's share of the Sleep deadline.
const LIVE_SLEEP_CWD_BUDGET_MS = 1_500

export abstract class DaemonPtySessionControl extends DaemonPtySessionInput {
  protected abstract adoptListedSessionForSleep(
    sessionId: string,
    deadlineMs?: number
  ): Promise<void>

  /** Reattaches without creating a session, recovering the endpoint before answering absence. */
  async attach(id: string): Promise<PtySpawnResult> {
    return this.withDaemonRetry(() => this.attachToDaemon(id))
  }

  private async attachToDaemon(id: string): Promise<PtySpawnResult> {
    const incarnationId = this.sessionIncarnations.get(id)
    await this.ensureConnected()
    if (!this.canDelegateBackgroundToDaemon) {
      this.setPtyBackgrounded(id, false)
    }

    // Why size-first: attach must ride the session's own geometry — a fixed
    // 80×24 here could resize a live agent's TUI — and a null size means the
    // daemon cannot prove the session, so refuse rather than risk a create.
    // Keep transport failures distinct from an answered "absent". Mapping a
    // dropped SSH/daemon connection to SessionNotFound would authorize a
    // duplicate shell or retire a live persisted owner.
    const size = await this.readAppliedSize(id, 'preserve')
    if (!size) {
      this.clearExitedSessionState(id, UNVERIFIED_PROCESS_EXIT_CODE, incarnationId)
      throw new SessionNotFoundError(id)
    }
    const result = await this.spawn({
      sessionId: id,
      cols: size.cols,
      rows: size.rows,
      attachOnly: true
    })
    if (result.exitedBeforeSpawnReply) {
      throw new SessionNotFoundError(id)
    }
    // A restarted runtime has never seen the surviving session's screen or title.
    return result
  }

  hasPty(id: string): boolean {
    return this.activeSessionIds.has(id)
  }

  /** Whether a spawn of this id would cold-restore saved history (the same probe spawn uses). */
  hasRestorableHistory(id: string): boolean {
    return this.historyReader?.hasRestorableHistory(id) ?? false
  }

  async probePtyLiveness(id: string): Promise<boolean | null> {
    try {
      if (!this.getSizeUnsupported && this.protocolVersion >= GET_SIZE_PROTOCOL_VERSION) {
        try {
          const result = await this.client.request<{ size: { cols: number; rows: number } | null }>(
            'getSize',
            { sessionId: id },
            LIVENESS_PROBE_TIMEOUT_MS
          )
          return result.size !== null
        } catch (error) {
          // Why the capability probe rather than the version alone: `getSize` shipped into an
          // already-released protocol without a bump, so a daemon can report a version that
          // implies support and still reject the request. Ask what it can do, not what its
          // number implies — and remember the answer so later probes skip the dead round trip.
          if (!isUnknownRequestTypeError(error)) {
            throw error
          }
          this.getSizeUnsupported = true
        }
      }
      // Why: a daemon without `getSize` would otherwise answer `null` forever, and one `null`
      // makes the whole owner fan-out unprovable — a dead pane could then never be retired.
      // `listSessions` is the same inventory legacy discovery routes by, and has existed since
      // the first daemon protocol. Requested directly rather than through `listProcesses` so a
      // liveness probe does not publish inventory audit observations as a side effect; both
      // rethrow on failure, so either way a dead socket stays `null` instead of reading absent.
      const { sessions } = await this.client.request<ListSessionsResult>(
        'listSessions',
        undefined,
        LIVENESS_PROBE_TIMEOUT_MS
      )
      return sessions.some((session) => session.sessionId === id && session.isAlive)
    } catch {
      return null
    }
  }

  async shutdown(
    id: string,
    opts: { immediate?: boolean; keepHistory?: boolean; deadlineMs?: number }
  ): Promise<void> {
    if (!opts.keepHistory) {
      await this.withHistorySpawnLock(id, () => this.shutdownWithHistoryLock(id, opts))
      return
    }
    if (this.disconnectOnlyPromise) {
      throw new Error('Cannot keep history after daemon disconnect has started')
    }
    const shutdown = this.shutdownKeepingHistory(id, opts)
    this.keepHistoryShutdowns.add(shutdown)
    try {
      await shutdown
    } finally {
      this.keepHistoryShutdowns.delete(shutdown)
    }
  }

  private async shutdownKeepingHistory(
    id: string,
    opts: { immediate?: boolean; keepHistory?: boolean; deadlineMs?: number }
  ): Promise<void> {
    // Adoption takes the spawn lock itself, so it must run before the final checkpoint and kill.
    await this.ensureConnected(opts.deadlineMs)
    await this.adoptListedSessionForSleep(id, opts.deadlineMs).catch(() => {})
    await this.withHistorySpawnLock(id, () => this.shutdownWithHistoryLock(id, opts))
  }

  protected async shutdownWithHistoryLock(
    id: string,
    opts: { immediate?: boolean; keepHistory?: boolean; deadlineMs?: number }
  ): Promise<void> {
    // Why: shutdown can be the first lazy-client operation after restart; connect
    // before killing so a healthy daemon session is not orphaned (#7742). Connect,
    // the final-checkpoint wait, and kill all share the caller's one absolute
    // deadline, so neither a wedged handshake nor a stalled history write can burn
    // the whole teardown budget before the kill even starts. Only the waits are
    // bounded — the checkpoint itself stays deadline-free and lossless (STA-4228).
    await this.ensureConnected(opts.deadlineMs)
    // Why: sleep/exact-stop kills the live PTY before the periodic checkpoint may run.
    // Force a final snapshot so wake can restore the pane users left.
    if (opts.keepHistory) {
      const sleepCwd = await this.readLiveSleepCwd(id, opts.deadlineMs)
      const committed = await this.runExclusiveCheckpoint(
        async () => {
          // set inside: a caller past its deadline leaves this checkpoint running without it
          if (sleepCwd) {
            this.sleepShellCwds.set(id, sleepCwd)
          }
          try {
            await this.checkpointSessions([id], { final: true, teardown: true })
          } finally {
            this.sleepShellCwds.delete(id)
          }
        },
        { callerDeadlineMs: opts.deadlineMs }
      )
      // Why throw instead of killing anyway: the snapshot the caller asked us to prove is still
      // being written. Killing here would race the wake-time restore source to disk, so report the
      // pty unverified and leave it alive — worktree sleep declines to commit it and retries.
      if (!committed) {
        throw new FinalCheckpointWaitExpiredError(id)
      }
      const detection = await this.historyReader?.detectColdRestoreState(id)
      const restoreInfo = detection?.status === 'restored' ? detection.restoreInfo : null
      const coldRestore = restoreInfo ? this.buildColdRestorePayload(restoreInfo) : null
      if (coldRestore) {
        this.coldRestoreCache.set(id, coldRestore)
        if (this.coldRestoreCache.has(id)) {
          this.sleepRestoreSessionIds.add(id)
        }
        // Why: physical exit must not mark intentional sleep as a clean end; the final checkpoint stays the wake-time recovery authority.
        this.historyManager?.suspendSession(id)
      } else if (
        detection?.status === 'unreadable' ||
        (detection?.status === 'restored' && detection.hasUnreadableRecovery)
      ) {
        this.historyManager?.suspendSession(id)
      }
    }
    await this.client.request(
      'kill',
      { sessionId: id, immediate: opts.immediate ?? false },
      remainingDaemonRequestTimeoutMs(opts.deadlineMs)
    )
    await this.completeShutdownWithHistoryLock(id, opts)
  }

  /** Complete an explicit close without issuing another kill; the caller holds the spawn/history lock. */
  protected async completeShutdownWithHistoryLock(
    id: string,
    opts: { keepHistory?: boolean }
  ): Promise<void> {
    this.activeSessionIds.delete(id)
    this.clearSessionAwaitingDaemonRecovery(id)
    this.dirtySessionVersions.delete(id)
    if (!opts.keepHistory) {
      this.coldRestoreCache.delete(id)
      this.sleepRestoreSessionIds.delete(id)
    }
    // Why: the !keepHistory path takes no final checkpoint, so clear sessionsNeedingFullCheckpoint here or it stays stranded (no-op under keepHistory).
    this.sessionsNeedingFullCheckpoint.delete(id)
    this.sessionsNeedingLiveCheckpoint.delete(id)
    this.sessionsNeedingContinuityCheckpoint.delete(id)
    this.deferredCheckpointTakes.delete(id)
    this.overlayDeadlineWarnedSessionIds.delete(id)
    this.periodicDeadlineWarnedSessionIds.delete(id)
    this.nonFinalAdmissionDeniedSessionIds.delete(id)
    this.lastFullCheckpointAt.delete(id)
    this.stopCheckpointTimerIfIdle()
    this.initialCwds.delete(id)
    // Why: only remove history on explicit close; sleep also calls shutdown but wake needs the dir intact for cold restore (opts.keepHistory).
    if (this.historyManager && !opts.keepHistory) {
      await this.historyManager
        .removeSession(id)
        .catch((err) => console.warn('[history] removeSession failed:', id, err))
    }

    // Why: the tombstone rejects reattach to a user-killed session; sleep legitimately reattaches on wake, so skip it under keepHistory.
    if (!opts.keepHistory) {
      this.killedSessionTombstones.delete(id)
      this.killedSessionTombstones.set(id, Date.now())
      if (this.killedSessionTombstones.size > MAX_TOMBSTONES) {
        const oldest = this.killedSessionTombstones.keys().next().value
        if (oldest) {
          this.killedSessionTombstones.delete(oldest)
        }
      }
    }
  }

  ackColdRestore(sessionId: string): void {
    this.coldRestoreCache.delete(sessionId)
    this.sleepRestoreSessionIds.delete(sessionId)
  }

  clearTombstone(sessionId: string): void {
    this.killedSessionTombstones.delete(sessionId)
  }

  protected buildColdRestorePayload(restoreInfo: ColdRestoreInfo): ColdRestorePayload | null {
    return coldRestorePayloadFromInfo(restoreInfo)
  }

  async sendSignal(id: string, signal: string): Promise<void> {
    await this.client.request('signal', { sessionId: id, signal })
  }

  async getCwd(id: string): Promise<string> {
    try {
      const result = await this.client.request<{ cwd: string | null }>('getCwd', {
        sessionId: id
      })
      return result.cwd ?? ''
    } catch {
      return ''
    }
  }

  /**
   * A native shell's folder at Sleep (OSC 7, else its process's cwd). Bash prints no OSC 7, so
   * without this the checkpoint keeps the spawn folder and Wake opens there (e.g. on a Linux host).
   */
  private async readLiveSleepCwd(id: string, deadlineMs?: number): Promise<string | null> {
    const budget = teardownReadBudgetMs(LIVE_SLEEP_CWD_BUDGET_MS, deadlineMs)
    if (budget <= 0 || !this.activeSessionIds.has(id)) {
      return null
    }
    try {
      const { cwd } = await this.client.request<{ cwd: string | null }>(
        'getCwd',
        { sessionId: id },
        budget
      )
      // A removed folder reads back from /proc as `<path> (deleted)`, which no shell can return to.
      return cwd && !cwd.endsWith(' (deleted)') ? cwd : null
    } catch {
      return null
    }
  }

  async getInitialCwd(id: string): Promise<string> {
    return this.initialCwds.get(id) ?? ''
  }

  // Why: resize() is fire-and-forget and can be dropped daemon-side; read the actually-applied size so the renderer can detect drift and re-assert.
  async getAppliedSize(id: string): Promise<{ cols: number; rows: number } | null> {
    return await this.readAppliedSize(id, 'suppress')
  }

  private async readAppliedSize(
    id: string,
    failureMode: 'preserve' | 'suppress'
  ): Promise<DaemonAppliedPtySize | null> {
    return await readDaemonAppliedPtySize({
      client: this.client,
      protocolVersion: this.protocolVersion,
      sessionId: id,
      failureMode,
      getSizeUnsupported: this.getSizeUnsupported,
      markGetSizeUnsupported: () => {
        this.getSizeUnsupported = true
      }
    })
  }
}
