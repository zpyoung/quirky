import { PhysicalExitTracker } from '../../shared/physical-exit-tracker'
import type { SubprocessHandle } from './session-subprocess-handle'
import { isProvenProcessExit } from '../../shared/terminal-exit-cause'
import type { TuiAgent } from '../../shared/tui-agent'
import {
  IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS,
  SESSION_FORCE_KILL_RETRY_MS
} from './immediate-kill-reply-budget'

const KILL_TIMEOUT_MS = 5_000
export { IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS, SESSION_FORCE_KILL_RETRY_MS }
const SESSION_FORCE_KILL_MAX_ATTEMPTS = 2

export type SessionTerminationControllerDeps = {
  sessionId: string
  subprocess: Pick<SubprocessHandle, 'kill' | 'forceKill' | 'signal' | 'dispose'>
  isExited(): boolean
  releaseProducerPause(opts: { resume: boolean; reason: 'released' | 'terminating' }): void
}

/** Owns a session's termination claim and every escalation past it: graceful signal, the bounded
 *  force-kill fallback, and the one-shot release of the native PTY handle. */
export class SessionTerminationController {
  private _isTerminating = false
  // Termination gave up on a live child: it still reserves the id, but its producer may be paused again.
  private gaveUp = false
  private killTimer: ReturnType<typeof setTimeout> | null = null
  private forceKillRequest: Promise<void> | null = null
  private subprocessDisposed = false
  private readonly exitNotice = new PhysicalExitTracker()
  private exitCode: number | undefined

  constructor(private readonly deps: SessionTerminationControllerDeps) {}

  get isTerminating(): boolean {
    return this._isTerminating
  }

  /** How a stream pause request is answered: terminating blocks it unless termination gave up; no viewer declines it. */
  streamPauseAnswer(hasViewer: boolean): true | 'terminating' | 'detached' {
    if (this.blocksProducerPause) {
      return 'terminating'
    }
    return hasViewer || 'detached'
  }

  private get blocksProducerPause(): boolean {
    return this._isTerminating && !this.gaveUp
  }

  recordExitNotice(code: number): void {
    this.exitCode = code
    this.exitNotice.markExited()
  }

  clearTerminating(): void {
    this._isTerminating = false
  }

  /** Claims termination synchronously so attach/re-entry cannot race async
   * teardown preparation. Returns false when another owner already claimed it. */
  beginTermination(): boolean {
    if (this.deps.isExited() || this._isTerminating) {
      return false
    }
    this.claimProducer()
    return true
  }

  /** Signals a root whose descendant snapshot has completed. */
  signalTerminationRoot(): void {
    if (this.deps.isExited()) {
      return
    }
    try {
      this.deps.subprocess.kill()
    } catch (error) {
      // Why: a rejected signal is not termination; reopen the session so a later retry can still target the live child.
      this.resetTerminationAfterSignalFailure()
      throw error
    }
  }

  /** Starts the graceful-kill deadline when a coordinator owns the snapshot-first portion of teardown. */
  scheduleForceDisposeFallback(): void {
    if (this.killTimer) {
      return
    }
    this.armForceKillFallback(KILL_TIMEOUT_MS, SESSION_FORCE_KILL_MAX_ATTEMPTS)
  }

  cancelForceKillFallback(): void {
    if (this.killTimer) {
      clearTimeout(this.killTimer)
      this.killTimer = null
    }
  }

  async forceKillAndWaitForExit(
    timeoutMs = IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS
  ): Promise<void> {
    if (this.deps.isExited()) {
      this.assertExitVerified()
      return
    }
    if (!this.blocksProducerPause) {
      this.claimProducer()
    }
    // Why: escalate a graceful termination now; waiting for the 5s timer would spend most of the physical-exit budget.
    await this.requestForceKillWithRetry().catch((error: unknown) => {
      this.giveUpProducer()
      throw error
    })
    await this.waitForPhysicalExit(timeoutMs)
  }

  signal(sig: string): void {
    if (this.deps.isExited()) {
      return
    }
    this.deps.subprocess.signal(sig)
  }

  /** Joins any in-flight request so disposal never starts a second process-group sweep. */
  forceKillDuringDispose(): Promise<void> {
    return this.requestForceKill()
  }

  disposeSubprocessHandle(): void {
    if (this.subprocessDisposed) {
      return
    }
    this.subprocessDisposed = true
    try {
      this.deps.subprocess.dispose()
    } catch (err) {
      // Why: dispose() should never throw, but if it does, callers must still complete their own cleanup (fanout, map removal).
      console.warn('[Session] subprocess.dispose() threw:', err)
    }
  }

  private claimProducer(): void {
    this._isTerminating = true
    this.gaveUp = false
    // Why: a paused child can be blocked inside write(); resume before any async snapshot so it handles termination promptly.
    this.deps.releaseProducerPause({ resume: true, reason: 'terminating' })
  }

  /** Every force-kill attempt was refused; the child lives on, so its stream owner may pause it again. */
  private giveUpProducer(): void {
    if (!this.gaveUp && this._isTerminating && !this.deps.isExited()) {
      this.gaveUp = true
      this.deps.releaseProducerPause({ resume: false, reason: 'released' })
    }
  }

  private resetTerminationAfterSignalFailure(): void {
    this._isTerminating = false
    this.cancelForceKillFallback()
    // The producer lives on; let its stream owner pause it again.
    this.deps.releaseProducerPause({ resume: false, reason: 'released' })
  }

  private armForceKillFallback(delayMs: number, attemptsRemaining: number): void {
    this.killTimer = setTimeout(() => {
      this.killTimer = null
      if (!this.deps.isExited()) {
        this.requestForceKill().catch((error: unknown) => {
          console.warn('[Session] failed to force-kill terminating subprocess:', error)
          // Why: a transient SIGKILL rejection must not consume the only fallback owner after graceful shutdown returned.
          if (attemptsRemaining > 1) {
            this.armForceKillFallback(SESSION_FORCE_KILL_RETRY_MS, attemptsRemaining - 1)
          } else {
            this.giveUpProducer()
          }
        })
      }
    }, delayMs)
  }

  /** Joiners await the in-flight request so their exit budget starts after signals are sent. */
  private requestForceKill(): Promise<void> {
    if (this.deps.isExited()) {
      return Promise.resolve()
    }
    if (!this.forceKillRequest) {
      const request = this.sendForceKill()
      this.forceKillRequest = request
      // A refused signal releases the claim so a retry can send again.
      request.catch(() => {
        if (this.forceKillRequest === request) {
          this.forceKillRequest = null
        }
      })
    }
    return this.forceKillRequest
  }

  private async sendForceKill(): Promise<void> {
    await this.deps.subprocess.forceKill()
  }

  private async requestForceKillWithRetry(): Promise<void> {
    let lastError: unknown
    for (let attempt = 0; attempt < SESSION_FORCE_KILL_MAX_ATTEMPTS; attempt++) {
      try {
        await this.requestForceKill()
        return
      } catch (error) {
        lastError = error
      }
      if (attempt + 1 < SESSION_FORCE_KILL_MAX_ATTEMPTS) {
        try {
          await this.exitNotice.waitForExit(
            SESSION_FORCE_KILL_RETRY_MS,
            () => new Error(`Retrying force-kill for PTY ${this.deps.sessionId}`)
          )
          return
        } catch {
          // The bounded waiter detached; retry the still-owned subprocess.
        }
      }
    }
    throw lastError
  }

  private async waitForPhysicalExit(timeoutMs: number): Promise<void> {
    await this.exitNotice.waitForExit(
      timeoutMs,
      () => new Error(`Timed out waiting for PTY process exit: ${this.deps.sessionId}`)
    )
    this.assertExitVerified()
  }

  private assertExitVerified(): void {
    if (this.exitCode !== undefined && !isProvenProcessExit(this.exitCode)) {
      throw new Error(`Unverified PTY process exit: ${this.deps.sessionId}`)
    }
  }
}
