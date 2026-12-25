import type { SummaryResult } from './summary-contract'

const KEPT = 32

/** Resolves once `run` settled or nobody waits any more. */
async function settledOr(signal: AbortSignal, run: Promise<void>): Promise<void> {
  const stopped = Promise.withResolvers<void>()
  const stop = () => stopped.resolve()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await Promise.race([run, stopped.promise])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Answers to questions about indexes that never change, so an equal question is walked once. It holds
 * no authority: whoever hands out an answer checks the grant first.
 */
export class KeptAnswers {
  private readonly kept = new Map<string, SummaryResult>()
  private readonly running = new Map<string, Promise<void>>()

  /** Null when `signal` aborts while an equal question of someone else is still running. */
  async read(
    key: string,
    signal: AbortSignal,
    ask: () => Promise<SummaryResult>
  ): Promise<SummaryResult | null> {
    for (;;) {
      if (signal.aborted) {
        return null
      }
      const known = this.kept.get(key)
      if (known) {
        this.kept.delete(key)
        this.kept.set(key, known)
        return known
      }
      const other = this.running.get(key)
      if (!other) {
        break
      }
      await settledOr(signal, other)
    }
    const run = ask()
    this.running.set(
      key,
      run.then(
        (answer) => {
          this.running.delete(key)
          this.keep(key, answer)
        },
        () => {
          this.running.delete(key)
        }
      )
    )
    return run
  }

  private keep(key: string, answer: SummaryResult): void {
    // Another try can get further than one that ran out of time.
    if (answer.reason === 'cancelled' || answer.limits.includes('time')) {
      return
    }
    if (answer.status === 'stale' || answer.status === 'unavailable') {
      return
    }
    this.kept.set(key, answer)
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= KEPT) {
        return
      }
      this.kept.delete(oldest)
    }
  }
}
