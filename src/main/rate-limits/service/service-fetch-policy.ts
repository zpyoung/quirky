import { RateLimitServiceFetchTargets } from './service-fetch-targets'
import {
  LIVE_CLAUDE_INGEST_DEDUPE_MS,
  MIN_REFETCH_MS,
  normalizeClaudeConfigDir,
  type ClaudeRuntimeAuthPreparation,
  type ClaudeStatusLineRateLimits,
  type NormalizedClaudeAccountSelectionTarget,
  type ProviderRateLimits
} from './service-types'
import { ClaudeLiveUsageWindow, sameClaudeUsageWindow } from '../claude-live-usage-window'
import { mapClaudeUsageWindow } from '../claude-usage-window'
import { claudeOAuthUsageDisabledResult } from '../claude-usage-result'
import { readUserClaudeConfigDir } from '../../claude-accounts/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/claude-profile-installed-router'

export abstract class RateLimitServiceFetchPolicy extends RateLimitServiceFetchTargets {
  private readonly liveClaudeSession = new ClaudeLiveUsageWindow()
  private readonly liveClaudeWeekly = new ClaudeLiveUsageWindow()
  private liveClaudeUsage: ProviderRateLimits | null = null
  protected claudeOAuthUsageEnabled = true
  protected claudeOAuthAbort = new AbortController()

  protected claudeUsageFetchSignal(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.claudeOAuthAbort.signal])
  }

  protected claudeUsageWithoutOAuth(): ProviderRateLimits {
    const live = this.lastClaudeAuthSnapshot ? this.liveClaudeUsage : null
    if (live) {
      const now = Date.now()
      const session =
        live.session?.resetsAt != null && live.session.resetsAt <= now ? null : live.session
      const weekly =
        live.weekly?.resetsAt != null && live.weekly.resetsAt <= now ? null : live.weekly
      if (session || weekly) {
        return session === live.session && weekly === live.weekly
          ? live
          : { ...live, session, weekly }
      }
    }
    return claudeOAuthUsageDisabledResult()
  }

  protected getMiniMaxCredentialError(message: string): ProviderRateLimits {
    return {
      provider: 'minimax',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: message,
      status: 'error',
      usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
    }
  }

  protected getZcodePlanCredentialError(message: string): ProviderRateLimits {
    return {
      provider: 'zcode',
      session: null,
      weekly: null,
      monthly: null,
      updatedAt: Date.now(),
      error: message,
      status: 'error',
      usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
    }
  }

  // Why: hitting a usage endpoint before its Retry-After expires burns the budget for nothing and keeps the 429 window alive.
  // A live post flips the snapshot back to ok, but the endpoint's Retry-After is still binding.
  protected isRetryAfterActive(limits: ProviderRateLimits | null): boolean {
    return Boolean(limits?.usageMetadata?.retryAtMs && limits.usageMetadata.retryAtMs > Date.now())
  }

  // Why: a live Claude session already streams fresh usage windows; spending the OAuth usage endpoint's tight budget on the same data invites 429s.
  protected isLiveClaudeUsageFresh(limits: ProviderRateLimits | null): boolean {
    return Boolean(
      limits?.status === 'ok' &&
      limits.usageMetadata?.source === 'live-session' &&
      Date.now() - limits.updatedAt < MIN_REFETCH_MS
    )
  }

  // Why: the statusline never carries the Fable window, so for an account that has one the live feed
  // cannot stand in for the OAuth poll; only accounts the feed fully covers skip it.
  protected shouldSkipAutomatedClaudeFetch(limits: ProviderRateLimits | null): boolean {
    return (
      this.isRetryAfterActive(limits) ||
      (this.isLiveClaudeUsageFresh(limits) && !limits?.fableWeekly)
    )
  }

  protected resolveClaudeFetchApply(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    // Why: a live statusline post can land while an OAuth cycle is in flight; a failed fetch must not
    // roll the bar back to the pre-cycle snapshot or flip the just-refreshed live data to error.
    // The 429's Retry-After still has to reach the poll gate, or every cycle re-hits the throttle.
    const current = this.state.claude
    if (fresh.status !== 'ok' && current && this.isLiveClaudeUsageFresh(current)) {
      const retryAtMs = fresh.usageMetadata?.retryAtMs
      return retryAtMs
        ? { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
        : current
    }
    return this.applyStalePolicy(fresh, previous)
  }

  protected rememberClaudeAuthSnapshot(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    claudeGeneration: number,
    claudeTarget: NormalizedClaudeAccountSelectionTarget
  ): void {
    // Why: an account switch during the resolver await already cleared the snapshot; restoring the outgoing account's configDir here would cross-attribute its live posts to the new bar.
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      !this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    ) {
      return
    }
    const configDir = normalizeClaudeConfigDir(
      authPreparation?.envPatch.CLAUDE_CONFIG_DIR ??
        getClaudeProfileRouter()?.userConfigDir() ??
        readUserClaudeConfigDir(process.env)
    )
    const provenance = authPreparation?.provenance ?? 'system'
    if (
      this.lastClaudeAuthSnapshot?.configDir !== configDir ||
      this.lastClaudeAuthSnapshot?.provenance !== provenance
    ) {
      this.liveClaudeSession.clear()
      this.liveClaudeWeekly.clear()
      this.liveClaudeUsage = null
    }
    this.lastClaudeAuthSnapshot = { configDir, provenance }
  }

  /** Ingest live Claude plan windows and report whether the selected account accepted them. */
  ingestLiveClaudeRateLimits(event: ClaudeStatusLineRateLimits): boolean {
    // Why: attribution needs the selected account's config dir; until a fetch cycle captures it, drop posts rather than guess the account.
    const snapshot = this.lastClaudeAuthSnapshot
    if (!snapshot) {
      // Why: breadcrumbs make a silently dark live feed diagnosable — dropped posts are otherwise invisible.
      console.debug('[rate-limits] dropped live Claude usage: no auth snapshot yet', {
        eventConfigDir: event.configDir
      })
      return false
    }
    // Why: sessions of other accounts (or other runtimes) report their own quota; mixing them into the active account's bar would lie.
    if (normalizeClaudeConfigDir(event.configDir) !== snapshot.configDir) {
      console.debug('[rate-limits] dropped live Claude usage: configDir mismatch', {
        eventConfigDir: event.configDir,
        snapshotConfigDir: snapshot.configDir
      })
      return false
    }
    const previous = this.state.claude
    const now = Date.now()
    const incomingSession = mapClaudeUsageWindow(event.fiveHour ?? undefined, 300)
    const incomingWeekly = mapClaudeUsageWindow(event.sevenDay ?? undefined, 10080)
    const freshSession = incomingSession
      ? this.liveClaudeSession.accept(
          previous?.session ?? null,
          incomingSession,
          event.sessionId,
          now
        )
      : null
    const freshWeekly = incomingWeekly
      ? this.liveClaudeWeekly.accept(previous?.weekly ?? null, incomingWeekly, event.sessionId, now)
      : null
    if (!freshSession && !freshWeekly) {
      return false
    }
    // Why: statusline payloads can carry a single window; an absent one means "no update", not "cleared" — keep the other bar populated.
    const session = freshSession ?? previous?.session ?? null
    const weekly = freshWeekly ?? previous?.weekly ?? null
    const unchanged =
      sameClaudeUsageWindow(previous?.session ?? null, session) &&
      sameClaudeUsageWindow(previous?.weekly ?? null, weekly)
    if (unchanged && ((incomingSession && !freshSession) || (incomingWeekly && !freshWeekly))) {
      return false
    }
    const liveSession = freshSession ?? this.liveClaudeUsage?.session ?? null
    const liveWeekly = freshWeekly ?? this.liveClaudeUsage?.weekly ?? null
    if (
      !this.liveClaudeUsage ||
      !sameClaudeUsageWindow(this.liveClaudeUsage.session, liveSession) ||
      !sameClaudeUsageWindow(this.liveClaudeUsage.weekly, liveWeekly)
    ) {
      this.liveClaudeUsage = {
        provider: 'claude',
        session: liveSession,
        weekly: liveWeekly,
        updatedAt: now,
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'live-session',
          lastSuccessfulSource: 'live-session',
          authProvenance: snapshot.provenance
        }
      }
    }
    if (!this.claudeOAuthUsageEnabled) {
      const live = this.claudeUsageWithoutOAuth()
      if (live !== previous) {
        this.updateState({ ...this.state, claude: live })
      }
      return true
    }
    if (
      previous?.status === 'ok' &&
      previous.usageMetadata?.source === 'live-session' &&
      (event.sessionId !== undefined || now - previous.updatedAt < LIVE_CLAUDE_INGEST_DEDUPE_MS) &&
      unchanged
    ) {
      return true
    }
    this.activeFailureStreakByProvider.claude = 0
    this.updateState({
      ...this.state,
      claude: {
        provider: 'claude',
        session,
        weekly,
        // Statusline doesn't report account balances or scoped windows.
        fableWeekly: previous?.fableWeekly ?? null,
        ...(previous?.monthly ? { monthly: previous.monthly } : {}),
        extraUsage: previous?.extraUsage ?? null,
        ...(previous?.planType ? { planType: previous.planType } : {}),
        updatedAt: now,
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'live-session',
          lastSuccessfulSource: 'live-session',
          credentialSource: previous?.usageMetadata?.credentialSource,
          retryAtMs: previous?.usageMetadata?.retryAtMs,
          authProvenance: snapshot.provenance
        }
      }
    })
    return true
  }
}
