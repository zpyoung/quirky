import { consumeCodexRateLimitResetCredit } from '../codex-fetcher'
import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'
import type { RateLimitState, CodexRateLimitResetResult } from './service-types'

export abstract class RateLimitServiceAccountRefresh extends RateLimitServiceInactiveAccounts {
  async refresh(): Promise<RateLimitState> {
    // Why: this user-directed refresh must bypass the poll throttle, else the click can no-op after wake/focus and feel broken.
    await this.fetchAll({ force: true })
    return this.getState()
  }

  async refreshIfStale(): Promise<RateLimitState> {
    // Why: reconnecting mobile subscribers need fresh backgrounded-desktop data, but replaying a subscription must not queue another forced fetch.
    const plan = this.getActiveWindowRefreshPlan(Date.now())
    await this.runActiveWindowRefreshPlan(plan)
    return this.getState()
  }

  async refreshGrok(): Promise<RateLimitState> {
    await this.fetchGrokOnly({ force: true })
    return this.getState()
  }

  invalidateOpenCodeGoCredentialState(options: { apiKeyCleared?: boolean } = {}): void {
    this.opencodeFetchGeneration += 1
    // Why: a key from env, OpenCode's DB or auth.json survives a cookie change; only clearing the saved key hides the chip.
    if (options.apiKeyCleared) {
      this.openCodeGoApiKeyConfigured = false
    }
    // Why: a credential change must discard the snapshot and any result still in flight.
    this.updateState({
      ...this.state,
      opencodeGo: this.withFetchingStatus(null, 'opencode-go')
    })
  }

  invalidateMiniMaxCredentialState(): void {
    this.minimaxFetchGeneration += 1
    // Why: saving/forgetting the cookie can race an in-flight fetch; clear the visible snapshot before any old-cookie result returns.
    this.updateState({
      ...this.state,
      minimax: this.withFetchingStatus(null, 'minimax')
    })
  }

  invalidateZcodeCredentialState(): void {
    this.zcodeFetchGeneration += 1
    // Why: saving/forgetting the plan key can race an in-flight fetch; clear the visible snapshot before any old-key result returns.
    this.updateState({
      ...this.state,
      zcode: this.withFetchingStatus(null, 'zcode')
    })
  }

  async refreshForCodexAccountChange(outgoingAccountId?: string | null): Promise<RateLimitState> {
    // Keep the outgoing snapshot even on plans without a session window.
    if (
      outgoingAccountId &&
      (this.state.codex?.session || this.state.codex?.weekly || this.state.codex?.monthly)
    ) {
      this.inactiveCodexCache.set(outgoingAccountId, this.state.codex)
    }
    this.codexFetchGeneration += 1
    // Why: a new account starts with a clean retry schedule.
    this.activeFailureStreakByProvider.codex = 0
    this.inactiveCodexAccountsGeneration += 1
    this.pruneInactiveCodexState()
    // Why: the switch must NOT reset the inactive-fetch debounce — re-probing
    // every inactive account per switch spawns codex in each credential home
    // and endangers rotating refresh tokens; the switcher shows the cached
    // snapshot (seeded above for the outgoing account) until the debounce ends.
    // Why: clear the old Codex view immediately, else the previous account's limits show under the newly selected identity until the next poll.
    this.updateState({
      ...this.state,
      codex: this.withFetchingStatus(null, 'codex')
    })
    await this.fetchCodexOnly({ force: true })
    return this.getState()
  }

  async refreshCodexForTarget(): Promise<RateLimitState> {
    this.codexFetchGeneration += 1
    this.activeFailureStreakByProvider.codex = 0
    this.updateState({
      ...this.state,
      codex: this.withFetchingStatus(this.state.codex, 'codex')
    })
    await this.fetchCodexOnly({ force: true })
    return this.getState()
  }

  async consumeCodexRateLimitResetCredit(options: {
    idempotencyKey: string
    codexHomePath: string | null
  }): Promise<CodexRateLimitResetResult> {
    const codexHomePath = options.codexHomePath
    const scopedStateBeforeReset = this.getState()
    try {
      const outcome = await consumeCodexRateLimitResetCredit({
        codexHomePath,
        idempotencyKey: options.idempotencyKey
      })
      const state = await this.fetchCodexResetResultState(
        codexHomePath,
        scopedStateBeforeReset,
        outcome
      )
      return { outcome, state }
    } catch (error) {
      await this.fetchCodexOnly({ force: true })
      throw error
    }
  }

  async refreshForClaudeAccountChange(outgoingAccountId?: string | null): Promise<RateLimitState> {
    // Why: snapshot the outgoing account's usage before clearing so the switcher's inline bars can show last-known data immediately.
    if (
      this.claudeOAuthUsageEnabled &&
      outgoingAccountId &&
      (this.state.claude?.session ||
        this.state.claude?.weekly ||
        this.state.claude?.fableWeekly ||
        this.state.claude?.monthly)
    ) {
      this.inactiveClaudeCache.set(outgoingAccountId, this.state.claude)
    }
    this.inactiveClaudeAccountsGeneration += 1
    this.pruneInactiveClaudeState()
    this.claudeFetchGeneration += 1
    // Why: a new account starts with a clean retry schedule.
    this.activeFailureStreakByProvider.claude = 0
    // Why: statusline posts from the outgoing account's sessions must not land on the incoming account's bar mid-switch.
    this.lastClaudeAuthSnapshot = null
    this.lastInactiveClaudeFetchAt = 0
    this.updateState({
      ...this.state,
      claude: this.claudeOAuthUsageEnabled
        ? this.withFetchingStatus(null, 'claude')
        : this.claudeUsageWithoutOAuth()
    })
    await this.fetchClaudeOnly({ force: true })
    return this.getState()
  }

  async refreshClaudeForTarget(): Promise<RateLimitState> {
    this.claudeFetchGeneration += 1
    this.activeFailureStreakByProvider.claude = 0
    this.updateState({
      ...this.state,
      claude: this.claudeOAuthUsageEnabled
        ? this.withFetchingStatus(this.state.claude, 'claude')
        : this.claudeUsageWithoutOAuth()
    })
    await this.fetchClaudeOnly({ force: true })
    return this.getState()
  }
}
