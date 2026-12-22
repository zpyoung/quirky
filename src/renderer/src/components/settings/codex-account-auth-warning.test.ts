import { describe, expect, it } from 'vitest'
import { isCodexAuthError } from '../../../../shared/codex-auth-errors'
import type { ProviderRateLimits } from '../../../../shared/rate-limit-types'
import { getCodexAccountAuthWarning } from './codex-account-auth-warning'

function codexLimits(error: string | null, status: ProviderRateLimits['status'] = 'error') {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: 1,
    error,
    status
  } satisfies ProviderRateLimits
}

describe('codex account auth warning', () => {
  it('recognizes Codex refresh-token failures as re-auth errors', () => {
    expect(
      isCodexAuthError(
        'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.'
      )
    ).toBe(true)
    expect(
      isCodexAuthError(
        'Error loading configuration: Your authentication session could not be refreshed automatically.'
      )
    ).toBe(true)
  })

  it('does not treat generic Codex availability failures as auth errors', () => {
    expect(isCodexAuthError('RPC timeout')).toBe(false)
    expect(
      isCodexAuthError('Codex CLI found but could not run - Node.js may not be in your PATH')
    ).toBe(false)
  })

  it('warns re-auth when the app-server quits over a dead refresh token', () => {
    expect(
      getCodexAccountAuthWarning({
        limits: codexLimits('Your ChatGPT session could not be refreshed. Please sign in again.'),
        activeAccountId: 'account-1',
        accountId: 'account-1'
      })
    ).toBe('stale-sign-in')
  })

  it('does not warn re-auth when the app-server quits over bad argv', () => {
    expect(
      getCodexAccountAuthWarning({
        limits: codexLimits(
          "Codex RPC process exited (exit code 2): error: invalid value 'untrusted' for '--ask-for-approval <APPROVAL_POLICY>'"
        ),
        activeAccountId: 'account-1',
        accountId: 'account-1'
      })
    ).toBeNull()
  })

  it('warns for the active account', () => {
    expect(
      getCodexAccountAuthWarning({
        limits: codexLimits(
          'Your access token could not be refreshed. Please log out and sign in again.'
        ),
        activeAccountId: 'account-1',
        accountId: 'account-1'
      })
    ).toBe('stale-sign-in')
  })

  it('preserves stale-sign-in warnings for an OAuth system default', () => {
    expect(
      getCodexAccountAuthWarning({
        limits: codexLimits(
          'Your access token could not be refreshed. Please log out and sign in again.'
        ),
        activeAccountId: null,
        accountId: null,
        authKind: 'oauth'
      })
    ).toBe('stale-sign-in')
  })

  it('does not warn for inactive accounts', () => {
    const limits = codexLimits(
      'Your access token could not be refreshed. Please log out and sign in again.'
    )

    expect(
      getCodexAccountAuthWarning({
        limits,
        activeAccountId: 'account-1',
        accountId: 'account-2'
      })
    ).toBeNull()
  })

  it('does not mislabel an API-key system default as needing re-authentication', () => {
    expect(
      getCodexAccountAuthWarning({
        limits: codexLimits('chatgpt authentication required to read rate limits'),
        activeAccountId: null,
        accountId: null,
        authKind: 'api-key'
      })
    ).toBeNull()
  })

  it('warns only when the active system default has no usable login', () => {
    const getWarning = (authKind: 'none' | 'api-key' | 'oauth') =>
      getCodexAccountAuthWarning({
        limits: null,
        activeAccountId: null,
        accountId: null,
        authKind
      })

    expect(getWarning('none')).toBe('missing-sign-in')
    expect(getWarning('api-key')).toBeNull()
    expect(getWarning('oauth')).toBeNull()

    expect(
      getCodexAccountAuthWarning({
        limits: null,
        activeAccountId: 'account-1',
        accountId: null,
        authKind: 'none'
      })
    ).toBeNull()
  })
})
