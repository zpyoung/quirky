/**
 * The Claude/Codex account services and the usage service they share, built the same way for
 * the desktop and for quirkyd. Nothing here may import Electron: quirkyd bundles this module.
 */
import type { Store } from './persistence'
import { RateLimitService } from './rate-limits/service'
import { CodexRuntimeHomeService } from './codex-accounts/runtime-home-service'
import { CodexAccountService } from './codex-accounts/service'
import { ClaudeRuntimeAuthService } from './claude-accounts/runtime-auth-service'
import { ClaudeAccountService } from './claude-accounts/service'
import { resolveKimiHome } from './kimi/kimi-runtime-home'
import { readMiniMaxSessionCookie } from './minimax/minimax-cookie-store'
import { readMiniMaxApiKey } from './minimax/minimax-api-key-store'
import { readZcodePlanApiKey } from './zcode/zcode-plan-api-key-store'
import { readOpenCodeGoApiKey } from './opencode/opencode-go-api-key-store'
import { normalizeCodexRuntimeSelection } from './codex-accounts/runtime-selection'
import { normalizeClaudeRuntimeSelection } from './claude-accounts/runtime-selection'
import type { ClaudeStatusLineRateLimits } from '../shared/claude-statusline-rate-limits'
import { ingestSessionInfoPlanWindows as ingestPlanWindows } from './fork-session-info/session-info-plan-window-correlation'

export type ProviderAccountServices = {
  rateLimits: RateLimitService
  codexRuntimeHome: CodexRuntimeHomeService
  codexAccounts: CodexAccountService
  claudeRuntimeAuth: ClaudeRuntimeAuthService
  claudeAccounts: ClaudeAccountService
}

export function createProviderAccountServices(
  store: Store,
  options: {
    codexAccountLifecycle?: ConstructorParameters<typeof CodexAccountService>[3]
    setClaudeStatusLineListener: (listener: (event: ClaudeStatusLineRateLimits) => void) => void
  }
): ProviderAccountServices {
  const rateLimits = new RateLimitService()
  const codexRuntimeHome = new CodexRuntimeHomeService(store)
  const codexAccounts = new CodexAccountService(
    store,
    rateLimits,
    codexRuntimeHome,
    options.codexAccountLifecycle
  )
  const claudeRuntimeAuth = new ClaudeRuntimeAuthService(store)
  const claudeAccounts = new ClaudeAccountService(store, rateLimits, claudeRuntimeAuth)
  rateLimits.setCodexHomePathResolver(() => codexRuntimeHome.prepareForRateLimitFetch())
  rateLimits.setKimiHomeResolver(() => resolveKimiHome())
  const applyClaudeUsagePolling = (enabled: boolean | undefined): void => {
    void rateLimits.setClaudeOAuthUsageEnabled(enabled !== false).catch((error: unknown) => {
      console.warn('[rate-limits] Failed to apply Claude polling preference:', error)
    })
  }
  store.onSettingsChanged((updates, settings) => {
    if ('claudeOAuthUsageEnabled' in updates) {
      applyClaudeUsagePolling(settings.claudeOAuthUsageEnabled)
    }
    if ('opencodeSessionCookie' in updates || 'opencodeWorkspaceId' in updates) {
      rateLimits.invalidateOpenCodeGoCredentialState()
      void rateLimits.refresh().catch((error: unknown) => {
        console.warn(
          '[rate-limits] Failed to refresh OpenCode Go usage after a settings change:',
          error
        )
      })
    }
    // Why: these three pick the MiniMax host and quota bucket, so a stale snapshot from the
    // previous endpoint would otherwise sit in the status bar until the next poll.
    if (
      'minimaxEndpoint' in updates ||
      'minimaxGroupId' in updates ||
      'minimaxUsageModels' in updates
    ) {
      rateLimits.invalidateMiniMaxCredentialState()
      void rateLimits.refresh().catch((error: unknown) => {
        console.warn(
          '[rate-limits] Failed to refresh MiniMax usage after a settings change:',
          error
        )
      })
    }
    // Why: the site picks the GLM Coding Plan quota host, so a stale snapshot from
    // the previous site would otherwise sit in the status bar until the next poll.
    if ('zcodePlanSite' in updates) {
      rateLimits.invalidateZcodeCredentialState()
      void rateLimits.refresh().catch((error: unknown) => {
        console.warn(
          '[rate-limits] Failed to refresh GLM Coding Plan usage after a settings change:',
          error
        )
      })
    }
  })
  rateLimits.setClaudeAuthPreparationResolver(() => claudeRuntimeAuth.prepareForRateLimitFetch())
  // Why: live Claude sessions stream usage windows through their statusLine command; feeding them here avoids OAuth usage-endpoint polling (and its 429s).
  options.setClaudeStatusLineListener((event) => ingestPlanWindows(rateLimits, event))
  rateLimits.setOpenCodeGoConfigResolver(() => {
    const settings = store.getSettings()
    return {
      sessionCookie: settings.opencodeSessionCookie,
      workspaceIdOverride: settings.opencodeWorkspaceId
    }
  }, readOpenCodeGoApiKey)
  rateLimits.setMiniMaxConfigResolver(() => {
    const settings = store.getSettings()
    const apiKey = readMiniMaxApiKey() ?? ''
    return {
      sessionCookie: apiKey ? '' : (readMiniMaxSessionCookie() ?? ''),
      groupId: settings.minimaxGroupId,
      models: settings.minimaxUsageModels,
      endpoint: settings.minimaxEndpoint,
      apiKey
    }
  })
  rateLimits.setZcodePlanConfigResolver(() => ({
    site: store.getSettings().zcodePlanSite ?? 'zai',
    apiKey: readZcodePlanApiKey() ?? ''
  }))
  rateLimits.setGeminiCliOAuthEnabledResolver(() => store.getSettings().geminiCliOAuthEnabled)
  // Reuse the meter switch so hidden Antigravity usage does not spawn agy.
  rateLimits.setAntigravityUsageEnabledResolver(() =>
    store.getUI().statusBarItems.includes('antigravity')
  )
  rateLimits.setNetworkProxySettingsResolver(() => store.getSettings())
  rateLimits.setInactiveClaudeAccountsResolver(() => {
    const settings = store.getSettings()
    const activeId = normalizeClaudeRuntimeSelection(settings).host
    return settings.claudeManagedAccounts
      .filter((account) => account.id !== activeId)
      .map((account) => ({
        id: account.id,
        managedAuthRuntime: account.managedAuthRuntime
      }))
  })
  rateLimits.setInactiveCodexAccountsResolver(() => {
    const settings = store.getSettings()
    const activeId = normalizeCodexRuntimeSelection(settings).host
    return settings.codexManagedAccounts
      .filter((account) => account.id !== activeId)
      .map((account) => ({
        id: account.id,
        resolveHome: () => {
          const resolved = codexRuntimeHome.resolveCodexManagedAccountHomeForInactiveFetch(account)
          return resolved.kind === 'ready'
            ? { kind: 'ready' as const, managedHomePath: resolved.homePath }
            : { kind: 'skip' as const }
        }
      }))
  })
  applyClaudeUsagePolling(store.getSettings().claudeOAuthUsageEnabled)
  // Why: every host runs the poll timer; ticks fetch only while a window or remote reader watches.
  rateLimits.start({ fetchImmediately: false })
  return { rateLimits, codexRuntimeHome, codexAccounts, claudeRuntimeAuth, claudeAccounts }
}
