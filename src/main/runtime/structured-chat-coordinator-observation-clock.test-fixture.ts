import { expect, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import type { QuirkyRuntimeService } from './quirky-runtime'
import { waitForStructuredAgentSessionRecovery } from './structured-agent-session-runtime'

export function createCoordinatorMailObservationClock(
  getHost: () => StructuredAgentSessionHost,
  sessionId: string
) {
  let active = false
  const pending = new Map<ReturnType<typeof setTimeout>, Error>()
  return {
    start(): void {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const schedule = globalThis.setTimeout
      const cancel = globalThis.clearTimeout
      globalThis.setTimeout = (fn, delay, ...args) => {
        const timer = schedule(
          (...callArgs: unknown[]) => {
            pending.delete(timer)
            fn(...callArgs)
          },
          delay,
          ...args
        )
        pending.set(timer, new Error(`Retained timer, delay ${delay} ms`))
        return timer
      }
      globalThis.clearTimeout = (timer) => {
        if (timer !== undefined) {
          pending.delete(timer)
        }
        cancel(timer)
      }
      active = true
    },
    async observe(ms: number): Promise<void> {
      if (!active) {
        await new Promise((resolve) => setTimeout(resolve, ms))
        return
      }
      await vi.advanceTimersByTimeAsync(ms)
      await waitForStructuredAgentSessionRecovery()
      await getHost().flushStreamedEvents(sessionId)
      await new Promise<void>((resolve) => setImmediate(resolve))
    },
    async edgesAnswered(
      runtime: Pick<QuirkyRuntimeService, 'onStructuredSessionStatusForMail'>,
      wait: { timeout: number }
    ): Promise<void> {
      const reads = vi.spyOn(getHost(), 'journalSnapshot')
      runtime.onStructuredSessionStatusForMail({ sessionId, status: null })
      runtime.onStructuredSessionStatusForMail({ sessionId, status: 'idle' })
      await vi.waitFor(() => expect(reads).toHaveBeenCalled(), wait)
      await Promise.all(reads.mock.results.map((read) => read.value))
      await new Promise((resolve) => setImmediate(resolve))
      reads.mockRestore()
    },
    async drainClosedDatabaseRepair(): Promise<void> {
      if (!active) {
        return
      }
      // The runtime's orphan mailbox repair must still run against the closed database.
      await vi.advanceTimersByTimeAsync(2_000)
      await waitForStructuredAgentSessionRecovery()
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (vi.getTimerCount() !== 0) {
        for (const error of pending.values()) {
          console.error(error.stack)
        }
      }
      expect(vi.getTimerCount()).toBe(0)
    },
    restore(): void {
      if (active) {
        vi.useRealTimers()
      }
      pending.clear()
      active = false
    }
  }
}
