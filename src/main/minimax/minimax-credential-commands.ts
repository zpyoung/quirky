/**
 * MiniMax usage credentials on this host, shared by the desktop's IPC and the runtime RPC so a
 * paired client saves them where the usage poller runs. Nothing here may import Electron.
 */
import {
  clearMiniMaxSessionCookie,
  getMiniMaxSessionCookieProtection,
  hasMiniMaxSessionCookie,
  COOKIE_ENVELOPE_PREFIX,
  getMiniMaxCookiePath,
  saveMiniMaxSessionCookie
} from './minimax-cookie-store'
import {
  clearMiniMaxApiKey,
  getMiniMaxApiKeyProtection,
  hasMiniMaxApiKey,
  miniMaxApiKeyEnvelopeFile,
  saveMiniMaxApiKey
} from './minimax-api-key-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { clearMiniMaxSessionCookieJar } from '../rate-limits/minimax/minimax-request-context'
import { refreshAfterCredentialChange } from '../ipc/credential-change-rate-limit-refresh'
import { getMainHttpClient } from '../network/http-client'
import type { RateLimitService } from '../rate-limits/service'
import type { MiniMaxCredentialsStatus } from '../../shared/minimax-credentials-status'
import type { SavedCredentialUnreadable } from '../credentials/saved-credential-readability'
import type { SecretOperation } from '../../shared/secret-store'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateMiniMaxCredentialState'>

export async function getMiniMaxCredentialsStatus(): Promise<MiniMaxCredentialsStatus> {
  const cookieConfigured = hasMiniMaxSessionCookie()
  const apiKeyConfigured = hasMiniMaxApiKey()
  return {
    configured: cookieConfigured || apiKeyConfigured,
    cookieConfigured,
    apiKeyConfigured,
    cookieProtection: cookieConfigured ? getMiniMaxSessionCookieProtection() : null,
    apiKeyProtection: apiKeyConfigured ? getMiniMaxApiKeyProtection() : null,
    sessionCookieSupported: getMainHttpClient().partitionSession !== undefined,
    cookieUnreadable: cookieConfigured ? await cookieUnreadable() : undefined,
    apiKeyUnreadable: apiKeyConfigured
      ? await savedCredentialUnreadable(miniMaxApiKeyEnvelopeFile())
      : undefined
  }
}

function cookieUnreadable(): SecretOperation<SavedCredentialUnreadable | undefined> {
  return savedCredentialUnreadable({
    path: getMiniMaxCookiePath(),
    envelopePrefix: COOKIE_ENVELOPE_PREFIX,
    legacyRaw: true
  })
}

/** For a paired client's save; forgetting is always allowed, since nobody here can read the file. */
export async function assertMiniMaxCredentialOpensHere(
  credential: 'apiKey' | 'cookie'
): Promise<void> {
  const unreadable = await (credential === 'apiKey'
    ? savedCredentialUnreadable(miniMaxApiKeyEnvelopeFile())
    : cookieUnreadable())
  if (unreadable === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere(
      credential === 'apiKey' ? 'MiniMax API key' : 'MiniMax session cookie'
    )
  }
  if (unreadable === 'unreadable') {
    throw new Error('The saved MiniMax credential could not be opened; it was not replaced.')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateMiniMaxCredentialState(),
    `[minimax] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveMiniMaxSessionCookieCredential(
  rateLimits: UsageRefresher | null,
  cookie: unknown
): Promise<MiniMaxCredentialsStatus> {
  // Why: the value arrives as unknown over IPC/RPC; the declared type is compile-time only.
  if (typeof cookie !== 'string') {
    throw new Error('MiniMax session cookie must be a string')
  }
  // Why: the cookie fetch runs in the desktop's browser session; refuse rather than store a dead key.
  if (getMainHttpClient().partitionSession === undefined) {
    throw new Error(
      'MiniMax session cookies need the Quirky desktop app on this computer. Save an API key instead.'
    )
  }
  await saveMiniMaxSessionCookie(cookie)
  refreshAfterChange(rateLimits, 'save')
  return getMiniMaxCredentialsStatus()
}

export async function clearMiniMaxSessionCookieCredential(
  rateLimits: UsageRefresher | null
): Promise<MiniMaxCredentialsStatus> {
  await clearMiniMaxSessionCookie()
  try {
    await clearMiniMaxSessionCookieJar()
  } catch (error) {
    console.error('[minimax] failed to clear session cookie jar after credential clear:', error)
  }
  refreshAfterChange(rateLimits, 'clear')
  return getMiniMaxCredentialsStatus()
}

export async function saveMiniMaxApiKeyCredential(
  rateLimits: UsageRefresher | null,
  key: unknown
): Promise<MiniMaxCredentialsStatus> {
  if (typeof key !== 'string') {
    throw new Error('MiniMax API key must be a string')
  }
  await saveMiniMaxApiKey(key)
  refreshAfterChange(rateLimits, 'save')
  return getMiniMaxCredentialsStatus()
}

export async function clearMiniMaxApiKeyCredential(
  rateLimits: UsageRefresher | null
): Promise<MiniMaxCredentialsStatus> {
  await clearMiniMaxApiKey()
  refreshAfterChange(rateLimits, 'clear')
  return getMiniMaxCredentialsStatus()
}
