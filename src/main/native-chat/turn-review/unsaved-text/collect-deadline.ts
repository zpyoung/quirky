import { waitForPromiseWithSignal } from '../../../../shared/abort-signal-reason'

export type CollectDeadline = {
  /** The work's result, or null once time is up. Rejects when the revert is abandoned. */
  settle: <T>(work: Promise<T>) => Promise<T | null>
  passed: () => boolean
  clear: () => void
}

/** One time limit and one abort signal shared by every step of a collect. */
export function startCollectDeadline(ms: number, signal?: AbortSignal): CollectDeadline {
  let passed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      passed = true
      resolve(null)
    }, ms)
  })
  return {
    settle: (work) => waitForPromiseWithSignal(Promise.race([work, expiry]), signal),
    passed: () => passed,
    clear: () => clearTimeout(timer)
  }
}
