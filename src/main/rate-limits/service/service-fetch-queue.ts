import { RateLimitServiceProviderCycles } from './service-provider-cycles'

type FetchCycle = (signal: AbortSignal) => Promise<void>

export abstract class RateLimitServiceFetchQueue extends RateLimitServiceProviderCycles {
  protected async fetchAll(options?: { force?: boolean }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this.fullFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    await this.runCycleThenQueued((signal) => this.runFetchAllCycle(signal, options))
  }

  protected async fetchCodexOnly(options?: { force?: boolean }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this.codexOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    await this.runCycleThenQueued((signal) => this.runFetchCodexOnlyCycle(signal))
  }

  protected async fetchClaudeOnly(options?: { force?: boolean }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this.claudeOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    await this.runCycleThenQueued((signal) => this.runFetchClaudeOnlyCycle(signal, options))
  }

  protected async fetchGrokOnly(options?: { force?: boolean }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this.grokOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    await this.runCycleThenQueued((signal) => this.runFetchGrokOnlyCycle(signal))
  }

  private async runCycleThenQueued(initialCycle: FetchCycle): Promise<void> {
    this.isFetching = true
    try {
      let cycle: FetchCycle | null = initialCycle
      while (cycle) {
        const signal = await this.runWithFetchAbortSignal(cycle)
        if (signal.aborted) {
          break
        }
        // Why: requests can arrive during any cycle, follow-ups included, so re-read the queue after each one.
        cycle = this.takeQueuedCycle()
      }
    } finally {
      this.isFetching = false
      this.resolveFetchIdleWaiters()
    }
  }

  // Why: only user-directed (force) fetches may bypass a provider's Retry-After gate; queued cycles force because only forced calls queue them.
  private takeQueuedCycle(): FetchCycle | null {
    if (this.fullFetchQueued) {
      this.fullFetchQueued = false
      return (signal) => this.runFetchAllCycle(signal, { force: true })
    }
    if (this.codexOnlyFetchQueued) {
      this.codexOnlyFetchQueued = false
      return (signal) => this.runFetchCodexOnlyCycle(signal)
    }
    if (this.claudeOnlyFetchQueued) {
      this.claudeOnlyFetchQueued = false
      return (signal) => this.runFetchClaudeOnlyCycle(signal, { force: true })
    }
    if (this.grokOnlyFetchQueued) {
      this.grokOnlyFetchQueued = false
      return (signal) => this.runFetchGrokOnlyCycle(signal)
    }
    return null
  }
}
