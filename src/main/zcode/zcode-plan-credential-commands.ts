/**
 * The GLM Coding Plan key on this host, shared by the desktop's IPC and the runtime RPC so a
 * paired client saves it where the usage poller runs. Nothing here may import Electron.
 */
import {
  clearZcodePlanApiKey,
  getZcodePlanApiKeyProtection,
  hasZcodePlanApiKey,
  API_KEY_ENVELOPE_PREFIX,
  getZcodePlanApiKeyPath,
  saveZcodePlanApiKey
} from './zcode-plan-api-key-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { hasZcodeCliPlanCredentials } from '../rate-limits/zcode-usage-fetcher'
import { refreshAfterCredentialChange } from '../ipc/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../rate-limits/service'
import type { ZcodePlanCredentialsStatus } from '../../shared/zcode-plan-sites'
import type { SavedCredentialUnreadable } from '../credentials/saved-credential-readability'
import type { SecretOperation } from '../../shared/secret-store'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateZcodeCredentialState'>

export async function getZcodePlanCredentialsStatus(): Promise<ZcodePlanCredentialsStatus> {
  const apiKeyConfigured = hasZcodePlanApiKey()
  return {
    apiKeyConfigured,
    zcodeCliConfigured: hasZcodeCliPlanCredentials(),
    apiKeyProtection: getZcodePlanApiKeyProtection(),
    apiKeyUnreadable: apiKeyConfigured ? await apiKeyUnreadable() : undefined
  }
}

function apiKeyUnreadable(): SecretOperation<SavedCredentialUnreadable | undefined> {
  return savedCredentialUnreadable({
    path: getZcodePlanApiKeyPath(),
    envelopePrefix: API_KEY_ENVELOPE_PREFIX
  })
}

/** For a paired client's save; forgetting is always allowed, since nobody here can read the file. */
export async function assertZcodePlanApiKeyOpensHere(): Promise<void> {
  const unreadable = await apiKeyUnreadable()
  if (unreadable === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('GLM Coding Plan API key')
  }
  if (unreadable === 'unreadable') {
    throw new Error('The saved GLM Coding Plan API key could not be opened; it was not replaced.')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateZcodeCredentialState(),
    `[zcode] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveZcodePlanApiKeyCredential(
  rateLimits: UsageRefresher | null,
  key: unknown
): Promise<ZcodePlanCredentialsStatus> {
  // Why: the value arrives as unknown over IPC/RPC; the declared type is compile-time only.
  if (typeof key !== 'string') {
    throw new Error('GLM Coding Plan API key must be a string')
  }
  await saveZcodePlanApiKey(key)
  refreshAfterChange(rateLimits, 'save')
  return getZcodePlanCredentialsStatus()
}

export async function clearZcodePlanApiKeyCredential(
  rateLimits: UsageRefresher | null
): Promise<ZcodePlanCredentialsStatus> {
  await clearZcodePlanApiKey()
  refreshAfterChange(rateLimits, 'clear')
  return getZcodePlanCredentialsStatus()
}
