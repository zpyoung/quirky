export type InvocationClock = {
  /** Stands the clock still until the returned function is called; pauses may overlap. */
  pause(): () => void
  stop(): void
}

/** A command's time limit, which doesn't run while the host does long work on its behalf. */
export function startInvocationClock(limitMs: number, onExpire: () => void): InvocationClock {
  let remainingMs = limitMs
  let startedAt = Date.now()
  let pauses = 0
  let stopped = false
  let timer = setTimeout(onExpire, limitMs)
  return {
    pause() {
      if (pauses++ === 0) {
        clearTimeout(timer)
        remainingMs -= Date.now() - startedAt
      }
      let released = false
      return () => {
        if (released) {
          return
        }
        released = true
        if (--pauses === 0 && !stopped) {
          startedAt = Date.now()
          timer = setTimeout(onExpire, Math.max(0, remainingMs))
        }
      }
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    }
  }
}
