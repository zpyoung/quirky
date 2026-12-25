import {
  createPanelMessageBudget,
  type PanelMessageBudget
} from '../../shared/plugins/plugin-panel-message-budget'

export const RESOURCE_CATALOG_LIMITS = {
  calls: 60,
  /** A caller that keeps asking for what it can't have waits sooner. */
  refusals: 10,
  perMs: 60_000,
  callers: 256
} as const

type Attempts = {
  calls: PanelMessageBudget
  refusals: PanelMessageBudget
  isWaiting: boolean
}

/** Limits each caller on its own, so one that retries in a loop can't hold up another. */
export class ResourceCatalogAttempts {
  private readonly callers = new Map<string, Attempts>()

  /** Null when the call may run. `isFirst` is true once for each time a caller has to wait. */
  admit(caller: string): { retryAfterMs: number; isFirst: boolean } | null {
    const attempts = this.of(caller)
    const now = Date.now()
    const waits = [attempts.calls, attempts.refusals].map((budget) => budget.retryAfterMs?.(now))
    const retryAfterMs = Math.max(...waits.map((wait) => wait ?? 0))
    const isFirst = !attempts.isWaiting
    attempts.isWaiting = retryAfterMs > 0
    if (retryAfterMs > 0) {
      return { retryAfterMs, isFirst }
    }
    attempts.calls.admit(now, 0)
    return null
  }

  refuse(caller: string): void {
    this.of(caller).refusals.admit(Date.now(), 0)
  }

  private of(caller: string): Attempts {
    const { calls, refusals, perMs, callers } = RESOURCE_CATALOG_LIMITS
    const attempts = this.callers.get(caller) ?? {
      calls: createPanelMessageBudget({ maxMessages: calls, perMs }),
      refusals: createPanelMessageBudget({ maxMessages: refusals, perMs }),
      isWaiting: false
    }
    // Kept in order of use, so the one dropped is the one that was quiet the longest.
    this.callers.delete(caller)
    this.callers.set(caller, attempts)
    const [oldest] = this.callers.keys()
    if (this.callers.size > callers && oldest !== undefined) {
      this.callers.delete(oldest)
    }
    return attempts
  }
}
