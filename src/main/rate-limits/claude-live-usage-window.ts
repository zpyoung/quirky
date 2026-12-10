import type { RateLimitWindow } from '../../shared/rate-limit-types'
import { BoundedMap } from '../../shared/bounded-map'

// Claude's statusline uses seconds; its OAuth API may include subseconds.
const RESET_TOLERANCE_MS = 60_000

function sameReset(left: number | null, right: number | null): boolean {
  return left === null || right === null
    ? left === right
    : Math.abs(left - right) <= RESET_TOLERANCE_MS
}

export function sameClaudeUsageWindow(
  left: RateLimitWindow | null,
  right: RateLimitWindow | null
): boolean {
  return (
    left === right ||
    Boolean(
      left &&
      right &&
      left.usedPercent === right.usedPercent &&
      sameReset(left.resetsAt, right.resetsAt)
    )
  )
}

/** Orders account usage from overlapping sessions without treating a stale pane as a reset. */
export class ClaudeLiveUsageWindow {
  private readonly reports = new BoundedMap<string, { window: RateLimitWindow; adopted: boolean }>({
    maxEntries: 64
  })
  private resetAt: number | null = null

  clear(): void {
    this.reports.clear()
    this.resetAt = null
  }

  accept(
    current: RateLimitWindow | null,
    incoming: RateLimitWindow,
    sessionId: string | undefined,
    now: number
  ): RateLimitWindow | null {
    const last = sessionId === undefined ? undefined : this.reports.get(sessionId)
    const deadline = incoming.resetsAt
    const currentDeadline = current?.resetsAt ?? null
    const sameWindow = deadline !== null && sameReset(currentDeadline, deadline)
    const resetActive =
      this.resetAt !== null && this.resetAt > now && sameReset(this.resetAt, deadline)
    const sessionDropped = Boolean(
      last &&
      sameReset(last.window.resetsAt, deadline) &&
      last.window.usedPercent > incoming.usedPercent
    )
    const regression =
      sameWindow &&
      currentDeadline !== null &&
      currentDeadline > now &&
      current !== null &&
      incoming.usedPercent < current.usedPercent
    const confirmsReset = regression && sessionDropped && (!resetActive || last?.adopted)

    if (confirmsReset) {
      this.resetAt = deadline
      for (const report of this.reports.values()) {
        report.adopted = false
      }
    }
    if (sessionId !== undefined) {
      const adopted =
        confirmsReset ||
        (resetActive &&
          (last?.adopted || sessionDropped || sameClaudeUsageWindow(current, incoming)))
      this.reports.set(sessionId, {
        window: incoming,
        adopted: Boolean(adopted)
      })
    }

    if (
      deadline !== null &&
      currentDeadline !== null &&
      deadline < currentDeadline - RESET_TOLERANCE_MS
    ) {
      return null
    }
    if (
      (regression && !confirmsReset) ||
      (sameWindow &&
        resetActive &&
        !last?.adopted &&
        !sameClaudeUsageWindow(current, incoming) &&
        !confirmsReset)
    ) {
      return null
    }
    return sameClaudeUsageWindow(current, incoming) ? current : incoming
  }
}
