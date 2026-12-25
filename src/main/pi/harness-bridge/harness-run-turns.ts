import { HarnessBridgeError } from './host-module'

const REMEMBERED_RUNS = 256

/** Which turn each agent run of one Pi process belongs to. Both sides count runs from 1, so the
 *  extension names a turn without knowing Quirky's id for it. */
export class HarnessRunTurns {
  private readonly turns = new Map<number, string | null>()
  private readonly waiting = new Set<() => void>()
  private count = 0

  started(turnId: string | null): void {
    this.count += 1
    this.turns.set(this.count, turnId)
    this.turns.delete(this.count - REMEMBERED_RUNS)
    for (const wake of this.waiting) {
      wake()
    }
  }

  /** A person's message ended the turn of the run that goes on, and what follows belongs to theirs. */
  continuesIn(turnId: string): void {
    if (this.count > 0) {
      this.turns.set(this.count, turnId)
    }
  }

  /** The bridge can be quicker than Pi's own output, so a run just ahead is waited for. */
  async turnOf(run: number | null, signal: AbortSignal): Promise<string | null> {
    if (run === null) {
      return null
    }
    if (run > this.count + 1) {
      throw new HarnessBridgeError('run-mismatch')
    }
    if (run > this.count) {
      await this.nextRun(signal)
    }
    const turnId = this.turns.get(run)
    if (turnId === undefined) {
      throw new HarnessBridgeError('run-mismatch')
    }
    return turnId
  }

  /** The same, but undefined for a run too old to be remembered. */
  async rememberedTurnOf(run: number, signal: AbortSignal): Promise<string | null | undefined> {
    return run <= this.count - REMEMBERED_RUNS ? undefined : this.turnOf(run, signal)
  }

  private nextRun(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = (): void => {
        this.waiting.delete(wake)
        signal.removeEventListener('abort', abort)
      }
      const wake = (): void => {
        stop()
        resolve()
      }
      const abort = (): void => {
        stop()
        reject(signal.reason)
      }
      if (signal.aborted) {
        abort()
        return
      }
      this.waiting.add(wake)
      signal.addEventListener('abort', abort)
    })
  }
}
