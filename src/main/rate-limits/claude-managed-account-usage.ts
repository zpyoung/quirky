import {
  CLAUDE_SYSTEM_DEFAULT_USAGE_ACCOUNT_ID,
  type ProviderRateLimits
} from '../../shared/rate-limit-types'
import { getClaudeProfileRouter } from '../claude-accounts/claude-profile-installed-router'
import type { ClaudeManagedAccountUsageOptions } from './claude-usage-fetch-options'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { makeClaudeUsageResult } from './claude-usage-result'

/** Usage reads the account's own folder; a host account's comes from its id, never a stored path. */
export type InactiveClaudeAccount = {
  id: string
  managedAuthRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  wslLinuxAuthPath?: string | null
}

export async function fetchInactiveClaudeAccountUsage(
  account: InactiveClaudeAccount,
  options: ClaudeManagedAccountUsageOptions = {}
): Promise<ProviderRateLimits> {
  const router = getClaudeProfileRouter()
  if (!router || account.managedAuthRuntime === 'wsl') {
    return signInAgain()
  }
  const authPreparation =
    account.id === CLAUDE_SYSTEM_DEFAULT_USAGE_ACCOUNT_ID
      ? router.systemDefaultUsagePreparation()
      : router.accountUsagePreparation(account.id)
  const fetchOptions = {
    signal: options.signal,
    authPreparation,
    networkProxySettings: options.networkProxySettings
  }
  return authPreparation.provenance === 'system' && options.shareSystemDefaultRead
    ? options.shareSystemDefaultRead(() => fetchActiveClaudeRateLimits(fetchOptions))
    : fetchActiveClaudeRateLimits(fetchOptions)
}

function signInAgain(): ProviderRateLimits {
  return makeClaudeUsageResult('error', 'Sign in again to use this account.', {
    failureKind: 'missing-credentials',
    attemptedSources: []
  })
}
