import type { TerminalBacklogTimers } from './bridge-terminal-output-backlog'

export type ManualTimers = TerminalBacklogTimers & {
  pending: () => number
  /** Every delay a timer was armed with, in order. */
  delays: number[]
  fire: () => void
}

/** A clock a case drives, so the silence bound costs a test nothing to reach. */
export function manualTimers(): ManualTimers {
  const handlers = new Map<unknown, () => void>()
  const delays: number[] = []
  let nextHandle = 0
  return {
    set: (handler, ms) => {
      nextHandle += 1
      handlers.set(nextHandle, handler)
      delays.push(ms)
      return nextHandle
    },
    clear: (handle) => {
      handlers.delete(handle)
    },
    pending: () => handlers.size,
    delays,
    fire: () => {
      for (const [handle, handler] of handlers) {
        handlers.delete(handle)
        handler()
      }
    }
  }
}
