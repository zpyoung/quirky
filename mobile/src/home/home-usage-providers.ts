import {
  hasActiveProviderUsage,
  hasRenderableUsage,
  type AccountsSnapshot
} from '../components/account-usage-state'

export const HOME_USAGE_PROVIDERS = [
  { key: 'claude', label: 'Claude', id: 'claude' },
  { key: 'codex', label: 'Codex', id: 'codex' },
  { key: 'gemini', label: 'Gemini', id: 'gemini' },
  { key: 'opencodeGo', label: 'OpenCode Go', id: 'opencode-go' },
  { key: 'kimi', label: 'Kimi', id: 'kimi' },
  { key: 'antigravity', label: 'Antigravity', id: 'antigravity' },
  { key: 'minimax', label: 'MiniMax', id: 'minimax' },
  { key: 'grok', label: 'Grok', id: 'grok' },
  { key: 'cursor', label: 'Cursor', id: 'cursor' },
  { key: 'zcode', label: 'ZCode', id: 'zcode' }
] as const

type HomeUsageProvider = (typeof HOME_USAGE_PROVIDERS)[number]

export function showsHomeProviderUsage(snapshot: AccountsSnapshot, provider: HomeUsageProvider) {
  if (provider.key === 'claude' || provider.key === 'codex') {
    return hasRenderableUsage(snapshot, provider.key)
  }
  const limits = snapshot.rateLimits[provider.key]
  return limits?.provider === provider.id && hasActiveProviderUsage(limits)
}

export function hasHomeUsage(snapshot: AccountsSnapshot): boolean {
  return HOME_USAGE_PROVIDERS.some((provider) => showsHomeProviderUsage(snapshot, provider))
}
