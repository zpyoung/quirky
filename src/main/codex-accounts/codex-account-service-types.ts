import type {
  CodexManagedAccount,
  CodexRateLimitAccountsState,
  CodexManagedAccountSummary
} from '../../shared/managed-account-types'
import type { CodexResetCreditExpectedScope } from '../../shared/codex-reset-credit-scope'
import type { CodexRateLimitResetOutcome, RateLimitState } from '../../shared/rate-limit-types'

export type CodexAccountAddTarget = {
  runtime?: 'host' | 'wsl'
}

export type CodexAccountReauthenticateOptions = {
  /**
   * Local-only intent from the status bar's "Sign in to see usage" action: when
   * this account's runtime lane had no selection before login, activate the
   * account that just signed in instead of restoring the empty selection.
   */
  activateIfSelectionWasEmpty?: boolean
}

export type CodexAccountServiceLifecycle = {
  onHostSystemDefaultSelected?: () => void
}

export type ManagedCodexHomeLocation = {
  managedHomePath: string
  managedHomeRuntime: 'host' | 'wsl'
}

export type CodexResetCreditRejectedBeforeProviderReason =
  | 'targetChanged'
  | 'accountChanged'
  | 'accountRevisionChanged'
  | 'accountRuntimeChanged'
  | 'offerUnavailable'
  | 'offerChanged'

export type CodexResetCreditConsumedResult = {
  outcome: CodexRateLimitResetOutcome
  scope: CodexResetCreditExpectedScope
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
}

export type CodexResetCreditRejectedBeforeProviderResult = {
  status: 'rejectedBeforeProvider'
  retryDisposition: 'discardAttempt'
  reason: CodexResetCreditRejectedBeforeProviderReason
  scope: CodexResetCreditExpectedScope
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
}

export type CodexResetCreditConsumeResult =
  | CodexResetCreditConsumedResult
  | CodexResetCreditRejectedBeforeProviderResult

export function toCodexManagedAccountSummary(
  account: CodexManagedAccount
): CodexManagedAccountSummary {
  return {
    id: account.id,
    email: account.email,
    ...(account.displayName ? { displayName: account.displayName } : {}),
    managedHomeRuntime: account.managedHomeRuntime ?? 'host',
    providerAccountId: account.providerAccountId ?? null,
    workspaceLabel: account.workspaceLabel ?? null,
    workspaceAccountId: account.workspaceAccountId ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastAuthenticatedAt: account.lastAuthenticatedAt
  }
}
