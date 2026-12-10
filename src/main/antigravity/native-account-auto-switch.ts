import { createHash } from 'node:crypto'
import type { ProviderRateLimits } from '../../shared/rate-limit-types'
import {
  readAntigravitySwitchQuota,
  type AntigravitySwitchQuota
} from '../rate-limits/antigravity-switch-quota'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'

const MAX_OBSERVATION_AGE_MS = 10 * 60_000
// Don't install a login that may expire while the terminal starts.
const MIN_AUTH_REMAINING_MS = 60_000

type Observation = { digest: string; startedAt: number; quota: AntigravitySwitchQuota }

function credentialDigest(credential: AntigravityNativeCredential): string {
  return createHash('sha256').update(credential.contents).digest('hex')
}

function checkStoredAuth(
  account: StoredAntigravityAccount,
  now: number
): AntigravityNativeCredential | null {
  const native = parseAntigravityNativeCredential(account.credentials)
  return native.identity &&
    native.identity.subject === account.subject &&
    native.authMethod === account.authMethod &&
    (native.personalOAuthExpiresAt ?? 0) > now + MIN_AUTH_REMAINING_MS
    ? native
    : null
}

export class AntigravityAutoSwitchEvidence {
  private readonly observations = new Map<string, { attempt: object; reading?: Observation }>()

  invalidate(accountId: string): void {
    this.observations.delete(accountId)
  }

  clear(): void {
    this.observations.clear()
  }

  begin(accountId: string, native: AntigravityNativeCredential, startedAt: number) {
    const attempt = {}
    this.observations.set(accountId, { attempt })
    const digest = credentialDigest(native)
    return (limits: ProviderRateLimits, current: AntigravityNativeCredential): void => {
      if (
        this.observations.get(accountId)?.attempt !== attempt ||
        limits.provider !== 'antigravity' ||
        limits.status !== 'ok' ||
        limits.error !== null ||
        credentialDigest(current) !== digest
      ) {
        return
      }
      const quota = readAntigravitySwitchQuota(limits)
      if (quota) {
        this.observations.set(accountId, { attempt, reading: { digest, startedAt, quota } })
      }
    }
  }

  nextAccount(
    vault: AntigravityAccountVault,
    source: StoredAntigravityAccount,
    native: AntigravityNativeCredential,
    now: number
  ): StoredAntigravityAccount | undefined {
    if (
      !vault.terminalAutoSwitch ||
      native.contents !== source.credentials ||
      (native.personalOAuthExpiresAt ?? 0) <= now
    ) {
      return undefined
    }
    const blocked = this.freshQuota(source.id, native, now)
    // An unrestricted terminal could use either pool. Don't pivot on just one running out.
    if (
      !blocked?.some((window) => window.pool === 'gemini' && window.remaining === 0) ||
      !blocked.some((window) => window.pool === 'third-party' && window.remaining === 0)
    ) {
      return undefined
    }
    return vault.accounts.find((account) => {
      if (
        account.id === source.id ||
        account.subject === source.subject ||
        !this.observations.get(account.id)?.reading
      ) {
        return false
      }
      const login = checkStoredAuth(account, now)
      const quota = login && this.freshQuota(account.id, login, now)
      return quota?.every((window) => window.remaining > 0) === true
    })
  }

  private freshQuota(
    accountId: string,
    native: AntigravityNativeCredential,
    now: number
  ): AntigravitySwitchQuota | undefined {
    const reading = this.observations.get(accountId)?.reading
    return reading &&
      reading.startedAt <= now &&
      now - reading.startedAt <= MAX_OBSERVATION_AGE_MS &&
      reading.digest === credentialDigest(native) &&
      reading.quota.every((window) => window.resetsAt > now)
      ? reading.quota
      : undefined
  }
}

export class AntigravityAutoSwitchSuperseded extends Error {}
