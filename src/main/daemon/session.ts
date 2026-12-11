import { isValidPtySize } from './daemon-pty-size'
import type { SessionOutputPlane, AttachedClient } from './session-output-plane'
import { createSessionOutputPipeline } from './session-output-pipeline'
import { SessionProducerPause, type StreamStallHandler } from './session-producer-pause'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { TerminalShellRecoveryBarrier } from './terminal-shell-recovery-barrier'
import { SessionTerminationController } from './session-termination-controller'
import type { ChildProcessVerdictRead, SubprocessHandle } from './session-subprocess-handle'
import type { SessionOptions } from './session-options'
import type { TuiAgent } from '../../shared/tui-agent'
import { randomUUID } from 'node:crypto'
import { PtyStartupIngress } from '../../shared/pty-startup-ingress'
import type { ArmForegroundExitWatch } from '../../shared/pty-foreground-exit-watch'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '../../shared/pty-write-settlement'

import type {
  SessionState,
  ShellReadyState,
  TakePendingOutputResult,
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from './types'
import type { TerminalExitCause } from '../../shared/terminal-exit-cause'

export class Session {
  readonly sessionId: string
  readonly incarnationId = randomUUID()
  readonly terminalHandle: string | null
  readonly launchAgent: TuiAgent | null
  readonly wslDistro: string | null
  readonly processNameIsSpawnFile: boolean
  readonly shellIsRootChild: boolean
  private _state: SessionState = 'running'
  private _exitCode: number | null = null
  private _disposed = false
  private subprocess: SubprocessHandle
  private readonly onSessionExit?: (code: number) => void
  private readonly output: SessionOutputPlane
  private readonly producerPause: SessionProducerPause
  private readonly shellReady: SessionShellReadyBarrier
  private readonly termination: SessionTerminationController
  /** Public so the creating host can print its own notice as terminal output. */
  readonly startupIngress: PtyStartupIngress
  private readonly recoveryBarrier: TerminalShellRecoveryBarrier

  constructor(opts: SessionOptions) {
    this.sessionId = opts.sessionId
    this.terminalHandle = opts.terminalHandle ?? null
    this.launchAgent = opts.launchAgent ?? null
    this.wslDistro = opts.wslDistro ?? null
    this.subprocess = opts.subprocess
    this.processNameIsSpawnFile = opts.subprocess.processNameIsSpawnFile === true
    this.shellIsRootChild = opts.subprocess.shellIsRootChild === true
    this.onSessionExit = opts.onExit
    const pipeline = createSessionOutputPipeline({
      cols: opts.cols,
      rows: opts.rows,
      scrollback: opts.scrollback,
      wslDistro: opts.wslDistro,
      historySeedChunks: opts.historySeedChunks,
      historySeedAfterContent: opts.historySeedAfterContent,
      subprocess: this.subprocess,
      isAlive: () => !this._disposed && this._state !== 'exited'
    })
    this.output = pipeline.output
    this.recoveryBarrier = pipeline.recoveryBarrier
    this.producerPause = new SessionProducerPause(this.subprocess)
    this.termination = new SessionTerminationController({
      sessionId: this.sessionId,
      subprocess: this.subprocess,
      isExited: () => this._state === 'exited',
      releaseProducerPause: (pauseOpts) => this.producerPause.release(pauseOpts)
    })

    this.shellReady = new SessionShellReadyBarrier({
      sessionId: this.sessionId,
      subprocess: this.subprocess,
      responderParser: this.output.responderParser,
      shellReadySupported: opts.shellReadySupported,
      ...(opts.reportReadinessEvent ? { reportReadinessEvent: opts.reportReadinessEvent } : {}),
      shellReadyTimeoutMs: opts.shellReadyTimeoutMs,
      installDeviceAttributesFilter: () => this.output.installDeviceAttributesFilter(),
      releaseDeviceAttributesFilter: () => this.output.releaseDeviceAttributesFilter(),
      acceptStartupIngress: (data) => this.startupIngress.accept(data)
    })

    this.startupIngress = new PtyStartupIngress({
      ...(opts.startupIngress ? { intent: opts.startupIngress } : {}),
      ...(opts.ownerBackend ? { ownerBackend: opts.ownerBackend } : {}),
      write: (data) => this.subprocess.write(data),
      onEmission: (emission) => this.recoveryBarrier.accept(emission)
    })
    this.shellReady.startPromptReadinessProbe()
    this.subprocess.onData((data) => {
      if (!this._disposed) {
        this.shellReady.ingestSubprocessData(data)
      }
    })
    this.subprocess.onExit((code, cause) => this.handleSubprocessExit(code, cause))
  }

  get state(): SessionState {
    return this._state
  }

  get shellState(): ShellReadyState {
    return this.shellReady.state
  }

  get historySeedShellPosition(): string | undefined {
    return this.output.historySeedShellPosition
  }

  get historySeeded(): boolean | undefined {
    return this.output.historySeeded
  }

  get exitCode(): number | null {
    return this._exitCode
  }

  get isAlive(): boolean {
    return this._state !== 'exited'
  }

  /** A viewing client is attached; a dropped transport must clear this or pause/resume semantics leak. */
  get hasAttachedClients(): boolean {
    return this.output.hasAttachedClients
  }

  get isTerminating(): boolean {
    return this.termination.isTerminating
  }

  /** Claims termination synchronously so attach/re-entry cannot race async
   * teardown preparation. Returns false when another owner already claimed it. */
  beginTermination(): boolean {
    return this.termination.beginTermination()
  }

  get pid(): number {
    return this.subprocess.pid
  }

  write(data: string): boolean | void {
    if (this.isAlive && !this._disposed && this.shouldForwardInput(data)) {
      return this.subprocess.write(data)
    }
  }

  writeWithSettlement(data: string): WriteSettlement | Promise<WriteSettlement> {
    if (!this.isAlive || this._disposed || this.subprocess.isInputClosed?.()) {
      return writeRefused('provider_refused_write')
    }
    if (!this.shouldForwardInput(data)) {
      return WRITE_ACCEPTED
    }
    if (this.subprocess.writeWithSettlement) {
      return this.subprocess.writeWithSettlement(data)
    }
    if (this.subprocess.write(data) === false) {
      return writeRefused('transport_queue_full')
    }
    return this.subprocess.isInputClosed?.()
      ? writeUnverifiable('provider_threw_after_handoff', true)
      : WRITE_ACCEPTED
  }

  private shouldForwardInput(data: string): boolean {
    // Human input can reach rc-file readers while automatic startup commands wait.
    this.producerPause.noteInput(data)
    return !this._disposed && this.isAlive && !this.startupIngress.answerLiveQueryReply(data)
  }

  /** Quirky's own startup command: held by the shell-ready barrier until the shell can read it. */
  writeStartupCommand(data: string): void {
    if (this._state !== 'exited' && !this._disposed && !this.shellReady.tryEnqueue(data)) {
      this.subprocess.write(data)
    }
  }

  resize(cols: number, rows: number): void {
    if (this._state === 'exited' || this._disposed || !isValidPtySize(cols, rows)) {
      return
    }
    this.output.resize(cols, rows)
    this.subprocess.resize(cols, rows)
  }

  /** Producer-side flow control: stop reading the PTY fd so a flooding child blocks on write.
   *  Arms the lost-resume failsafe; re-pausing re-arms it. onStreamStall bounds a stream pause whose
   *  consumer never drains and never closes. */
  pauseProducer(source?: 'stream', onStall?: StreamStallHandler) {
    const exited = this._state === 'exited' || this._disposed
    const canPause = this.termination.streamPauseAnswer(this.hasAttachedClients)
    return exited ? 'exited' : this.producerPause.pause(source, canPause, onStall)
  }

  resumeProducer(source?: 'stream'): void {
    this.producerPause.resumeClient(source)
  }

  /** Signals a root whose descendant snapshot has completed. */
  signalTerminationRoot(): void {
    this.termination.signalTerminationRoot()
  }

  /** Starts the graceful-kill deadline when a coordinator owns the snapshot-first portion of teardown. */
  scheduleForceDisposeFallback(): void {
    this.termination.scheduleForceDisposeFallback()
  }

  async forceKillAndWaitForExit(timeoutMs?: number): Promise<void> {
    await this.termination.forceKillAndWaitForExit(timeoutMs)
  }

  signal(sig: string): void {
    this.termination.signal(sig)
  }

  attachClient(client: Omit<AttachedClient, 'token'>): symbol {
    const firstViewer = !this.output.hasAttachedClients
    const token = this.output.attachClient(client)
    this.producerPause.noteViewerAttached(firstViewer)
    return token
  }

  detachClient(token: symbol): void {
    this.output.detachClient(token)
    // Why: with no attached client nobody will send resumePty, so a paused shell would wedge until the failsafe; resume eagerly.
    if (!this.output.hasAttachedClients) {
      this.producerPause.release({ resume: true, reason: 'released' })
    }
  }

  detachAllClients(): void {
    this.output.clearClients()
    this.producerPause.release({ resume: true, reason: 'released' })
  }

  getSnapshot(opts: { scrollbackRows?: number } = {}): TerminalSnapshot | null {
    this.startupIngress.snapshotBarrier()
    return this.output.getSnapshot(opts)
  }

  getVisibleProjection(): TerminalVisibleProjectionSnapshot | null {
    this.startupIngress.snapshotBarrier()
    return this.output.getVisibleProjection()
  }

  getPartialEscapeTailAnsi(): string {
    return this.output.getPartialEscapeTailAnsi()
  }

  getAppliedSize(): { cols: number; rows: number } | null {
    return this.output.getAppliedSize()
  }

  takePendingOutput(
    includeSnapshot: boolean,
    opts: { teardownSnapshot?: boolean } = {}
  ): TakePendingOutputResult | null {
    if (this._disposed) {
      return null
    }
    const releasedHeldBytes =
      includeSnapshot && opts.teardownSnapshot === true ? this.prepareForFinalSnapshot() : ''
    return this.output.takePendingOutput(includeSnapshot, releasedHeldBytes, () =>
      this.getSnapshot()
    )
  }

  getCwd(): string | null {
    return this.output.getCwd()
  }

  inspectChildProcesses(fresh?: boolean, ignoreDetached?: boolean): ChildProcessVerdictRead {
    return this.subprocess.inspectChildProcesses?.(fresh, ignoreDetached) ?? 'unverifiable'
  }

  getForegroundProcess(options?: { rawFallback?: boolean; cachedOnly?: boolean }): string | null {
    return this.subprocess.getForegroundProcess(options)
  }

  async confirmForegroundProcess(): Promise<string | null> {
    return this.subprocess.confirmForegroundProcess?.() ?? this.subprocess.getForegroundProcess()
  }

  readonly watchForegroundExit: ArmForegroundExitWatch = (agent, signal) =>
    this.subprocess.watchForegroundExit?.(agent, signal) ?? Promise.resolve(null)

  confirmShellForeground(): Promise<boolean> {
    return this.recoveryBarrier.confirmOwnerSettled()
  }

  async settleShellOwnershipConfirmation(): Promise<void> {
    await this.recoveryBarrier.awaitProofSettled()
    // Why the fence: a snapshot at settle-resolution must not race the drained prompt's async parse.
    await this.output.flushParsedWrites()
  }

  clearScrollback(): void {
    this.output.clearScrollback(this.subprocess, this.shellReady.isGatingWrites)
  }

  resetInputModes(): void {
    this.output.applyInputModeGround(this.recoveryBarrier.groundInputModes())
  }

  prepareForFinalSnapshot(): string {
    const held = this.shellReady.releaseHeldBytes()
    this.startupIngress.snapshotBarrier(true)
    // Why last: snapshotBarrier can emit held spans into the barrier, and a
    // teardown checkpoint mid-episode must not lose the barrier's queued bytes.
    this.recoveryBarrier.flushPending()
    return held
  }

  dispose(): void {
    if (this._disposed) {
      return
    }

    // Why: `wasTerminating` below must be read BEFORE the `_state = 'exited'` flip — it guards the
    // "dispose while kill() in flight" case and the invariant needs the pre-flip `_state`; do NOT move it down.
    this.shellReady.releaseDeviceAttributes()
    this.shellReady.releaseHeldBytes()
    this.startupIngress.drainAndClose()
    // Why after drainAndClose (and before clearClients below): a dispose
    // mid-episode must deliver the barrier's queued bytes — drained ingress
    // included — while clients are attached and the emulator accepts writes.
    this.recoveryBarrier.flushPending()
    const wasTerminating = this.termination.isTerminating && this._state !== 'exited'
    const clientsToNotify = wasTerminating ? this.output.snapshotClients() : []
    if (wasTerminating) {
      this.termination.forceKillDuringDispose().catch(() => {})
      this._exitCode = -1
      this.termination.clearTerminating()
    }

    this.#teardownSubprocess()
    this._state = 'exited'

    this.output.clearClients()
    this.shellReady.clearPendingWrites()
    this.recoveryBarrier.dispose()
    this.output.disposeEmulator()

    for (const client of clientsToNotify) {
      client.onExit(-1, this.incarnationId)
    }
  }

  /** fd-release-only teardown for ALREADY-exited sessions still retained in the host map; skips
   *  SIGKILL, so callers MUST NOT use it on live sessions. Separate method because a reaped pid is
   *  eligible for POSIX reuse, so SIGKILL could otherwise hit an unrelated process. */
  disposeSubprocess(): void {
    this.#teardownSubprocess()
    this._state = 'exited'
  }

  /** Orderly-shutdown path (TerminalHost.dispose()) for live sessions: force-kills the child, then
   *  synchronously frees the ptmx fd, bypassing the 5s KILL_TIMEOUT_MS fallback. Does NOT fan out
   *  onExit (renderer reconnects cold after daemon exit). Callers MUST check isAlive first. */
  async forceKillAndDisposeSubprocess(): Promise<void> {
    // Why: daemon exit can't neutralize the native handle until a bounded retry lands and onExit proves the child was reaped.
    await this.forceKillAndWaitForExit()
    this.dispose()
  }

  /** Shared teardown for dispose()/forceKillAndDisposeSubprocess(). Does NOT set `_state` — the
   *  caller owns that after capturing pre-flip invariants (see the wasTerminating capture in dispose). */
  #teardownSubprocess(): void {
    if (this._disposed) {
      return
    }
    this._disposed = true
    this.output.markDisposed()
    // Why: never leave a paused fd behind on teardown; the handle's dead-guard makes this a no-op once the child is reaped.
    this.producerPause.release({ resume: true, reason: 'exited' })
    this.termination.cancelForceKillFallback()
    this.shellReady.dispose()
    this.termination.disposeSubprocessHandle()
  }

  private handleSubprocessExit(code: number, cause?: TerminalExitCause): void {
    if (this.termination.isTerminating) {
      cause = { kind: 'operator_close' }
    }
    this.termination.recordExitNotice(code)
    if (this._disposed) {
      return
    }

    this.shellReady.releaseDeviceAttributes()
    this.shellReady.disposePromptReadinessProbe()
    this.shellReady.releaseHeldBytes()
    this.startupIngress.drainAndClose()
    // Why after drainAndClose: drained ingress bytes re-enter the barrier and can
    // open a fresh episode; flushing here delivers them too. A shell exiting
    // mid-proof must not strand the queued post-133;D prompt — those bytes belong
    // to clients, records, and history before broadcastExit below.
    this.recoveryBarrier.flushPending()
    this._exitCode = code
    this._state = 'exited'
    this.termination.clearTerminating()
    // The PTY no longer accepts commands even if the child exit was unverified.
    this.producerPause.release({ resume: false, reason: 'exited' })

    this.termination.cancelForceKillFallback()
    this.shellReady.clearReadyTimer()
    this.shellReady.clearFlushGate()

    // Why: release the ptmx fd here or node-pty's _socket leaks the master fd until GC (docs/fix-pty-fd-leak.md).
    // Not via #teardownSubprocess: it flips `_disposed`, short-circuiting the later Session.dispose() reaper.
    this.termination.disposeSubprocessHandle()

    this.output.broadcastExit(code, this.incarnationId, cause)

    // Why: hand off to the owner's reaper (disposes emulator, drops session from host map); else dead sessions accumulate.
    this.onSessionExit?.(code)
  }

  closeStartupQueryAuthority(): number {
    return this.startupIngress.closeQueryAuthority()
  }
}
