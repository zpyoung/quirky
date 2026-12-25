import { LOOP_INTERRUPT_GRACE_MS } from '../../shared/fork-loops/loop-budget-terms'
import { abortableSleep, errorMessage } from './loop-agent-session'

const LIMIT_POLL_MS = 1000

/**
 * Keeps one agent turn inside a required time limit. It asks the agent to stop while there is still
 * time for the turn to end by itself, and gives up on the turn when the time is gone. Only active
 * time counts, so waiting for a person never interrupts anyone.
 */
async function enforceTurnLimit(args: {
  limitMs: number
  activeMs(): number
  interrupt(): Promise<void>
  /** Stops waiting for the turn. */
  giveUp(): void
  /** Aborts once the turn has ended. */
  signal: AbortSignal
  sleep?(ms: number, signal: AbortSignal): Promise<void>
}): Promise<void> {
  const { limitMs, signal, sleep = abortableSleep } = args
  let isInterrupted = false
  while (!signal.aborted) {
    const active = args.activeMs()
    if (active >= limitMs) {
      args.giveUp()
      return
    }
    if (!isInterrupted && active >= limitMs - LOOP_INTERRUPT_GRACE_MS) {
      isInterrupted = true
      try {
        await args.interrupt()
      } catch (error) {
        console.warn('[loops] could not interrupt a turn at its time limit:', errorMessage(error))
      }
    }
    await sleep(LIMIT_POLL_MS, signal)
  }
}

/**
 * Runs `observe` until the turn settles, or until its required time limit is used up. A turn that is
 * still going then is `isOverdue`, and nobody knows how long it really takes.
 */
export async function observeWithinLimit<T>(args: {
  limitMs: number | null
  signal: AbortSignal
  observe(signal: AbortSignal): Promise<T>
  activeMs(): number
  interrupt(): Promise<void>
  sleep?(ms: number, signal: AbortSignal): Promise<void>
}): Promise<{ settlement: T; isOverdue: boolean }> {
  const { limitMs, signal, observe, ...turn } = args
  if (limitMs === null) {
    return { settlement: await observe(signal), isOverdue: false }
  }
  const overdue = new AbortController()
  const ended = new AbortController()
  const watching = enforceTurnLimit({
    ...turn,
    limitMs,
    giveUp: () => overdue.abort(),
    signal: ended.signal
  })
  try {
    const settlement = await observe(AbortSignal.any([signal, overdue.signal]))
    return { settlement, isOverdue: overdue.signal.aborted && !signal.aborted }
  } finally {
    ended.abort()
    await watching
  }
}
