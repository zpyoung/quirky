import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../shared/managed-account-types'

export function getProviderAccountActiveId(
  selection: ClaudeRateLimitAccountsState | CodexRateLimitAccountsState
): string | null {
  return selection.activeAccountIdsByRuntime?.host ?? selection.activeAccountId ?? null
}
