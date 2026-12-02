export const SERVICE_RESTART_DELAYS_MS = [1_000, 5_000, 30_000] as const
export const SERVICE_RESTART_STEADY_DELAY_MS = 300_000
export const SERVICE_FAILED_THRESHOLD = 3
export const SERVICE_HEALTHY_RESET_MS = 600_000

/** Restart schedule for one service: tracks consecutive failures and the delay before the next try. */
export class PluginServiceBackoff {
  private failures = 0
  private healthySince: number | null = null

  get consecutiveFailures(): number {
    return this.failures
  }

  /** True once the failure count reaches the threshold at which the UI shows the error state. */
  get failed(): boolean {
    return this.failures >= SERVICE_FAILED_THRESHOLD
  }

  /** Marks the service healthy from `now`; repeated calls keep the first timestamp. */
  markHealthy(now: number): void {
    this.healthySince ??= now
  }

  /** Forgets the healthy timestamp; called whenever a new process is spawned. */
  clearHealthy(): void {
    this.healthySince = null
  }

  /** Clears the failure count when the service has been healthy long enough; returns whether it did. */
  resetIfHealthy(now: number): boolean {
    if (
      this.healthySince !== null &&
      this.failures > 0 &&
      now - this.healthySince >= SERVICE_HEALTHY_RESET_MS
    ) {
      this.failures = 0
      return true
    }
    return false
  }

  /** Records a failure and returns the delay before the next start. */
  recordFailure(now: number): number {
    this.resetIfHealthy(now)
    this.healthySince = null
    this.failures += 1
    return SERVICE_RESTART_DELAYS_MS[this.failures - 1] ?? SERVICE_RESTART_STEADY_DELAY_MS
  }
}
