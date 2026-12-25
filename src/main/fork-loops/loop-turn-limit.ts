import { LOOP_INTERRUPT_GRACE_MS } from '../../shared/fork-loops/loop-budget-terms'
import { abortableSleep, errorMessage } from './loop-agent-session'
import type { LoopDriverRuntime, PaneRef } from './loop-driver-types'

const LIMIT_POLL_MS = 1000
/** Kept back from the limit for ending an agent that ignored the interrupt. */
const STOP_MARGIN_MS = 10_000
const EXIT_POLLS = 8

/** How a turn that used up its time was ended. `still-running` when nobody saw its agent stop. */
export type TurnOverrun = 'stopped' | 'still-running'

/** Ends the agent's process by closing its tab. True only when the host saw the process go. */
export async function stopAgentProcess(
  runtime: Pick<LoopDriverRuntime, 'closeTerminalTab' | 'getPtyLivenessVerdict'>,
  { handle, ptyId }: PaneRef,
  sleep: (ms: number, signal: AbortSignal) => Promise<void> = abortableSleep
): Promise<boolean> {
  const { signal } = new AbortController()
  let isKilled = false
  // not awaited, because a host that never answers must not hold the turn open past its limit
  void runtime
    .closeTerminalTab?.(handle)
    .then(({ ptyKilled }) => {
      isKilled = ptyKilled
    })
    .catch((error: unknown) => {
      console.warn('[loops] could not close the tab of an agent at its time limit:', error)
    })
  for (let poll = 0; poll < EXIT_POLLS; poll += 1) {
    await sleep(LIMIT_POLL_MS, signal)
    if (isKilled || runtime.getPtyLivenessVerdict?.(ptyId)?.status === 'exited') {
      return true
    }
  }
  return false
}

/**
 * Keeps one agent turn inside a required time limit. It asks the agent to stop while there is still
 * time for the turn to end by itself, and ends the agent's process when it doesn't. Only active time
 * counts, so waiting for a person never interrupts anyone.
 */
async function enforceTurnLimit(args: {
  limitMs: number
  activeMs(): number
  interrupt(): Promise<void>
  stop(): Promise<boolean>
  giveUp(overrun: TurnOverrun): void
  signal: AbortSignal
  sleep?(ms: number, signal: AbortSignal): Promise<void>
}): Promise<void> {
  const { limitMs, signal, sleep = abortableSleep } = args
  let isInterrupted = false
  while (!signal.aborted) {
    const active = args.activeMs()
    if (active >= limitMs - STOP_MARGIN_MS) {
      args.giveUp((await args.stop()) ? 'stopped' : 'still-running')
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
 * Runs `observe` until the turn settles, or until its required time limit is used up. `overrun` is
 * null for a turn that ended by itself.
 */
export async function observeWithinLimit<T>(args: {
  limitMs: number | null
  signal: AbortSignal
  observe(signal: AbortSignal): Promise<T>
  activeMs(): number
  interrupt(): Promise<void>
  /** Ends the agent's process; answers whether it is known to be gone. */
  stop(): Promise<boolean>
  sleep?(ms: number, signal: AbortSignal): Promise<void>
}): Promise<{ settlement: T; overrun: TurnOverrun | null }> {
  const { limitMs, signal, observe, ...turn } = args
  if (limitMs === null) {
    return { settlement: await observe(signal), overrun: null }
  }
  const overdue = new AbortController()
  const ended = new AbortController()
  let overrun: TurnOverrun | null = null
  const watching = enforceTurnLimit({
    ...turn,
    limitMs,
    giveUp: (how) => {
      overrun = how
      overdue.abort()
    },
    signal: ended.signal
  })
  let settlement: T
  try {
    settlement = await observe(AbortSignal.any([signal, overdue.signal]))
  } finally {
    ended.abort()
    await watching
  }
  return { settlement, overrun: signal.aborted ? null : overrun }
}
