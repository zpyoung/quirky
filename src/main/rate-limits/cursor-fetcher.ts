import { createHash } from 'node:crypto'
import { getMainHttpClient } from '../network/http-client'
import type { ProviderRateLimits, UsageRateLimitSource } from '../../shared/rate-limit-types'
import { abortSignalWithTimeout } from '../lib/abort-signal-with-timeout'
import {
  readCursorAuthSession,
  type CursorAuthReadResult,
  type CursorAuthSession
} from './cursor-auth'
import { CURSOR_ON_DEMAND_BUCKET_NAME } from '../../shared/cursor-usage-buckets'
import { cursorSessionCookie, isCursorSessionTokenExpired } from './cursor-session-token'
import {
  mapCursorCurrentPeriodUsage,
  mapCursorLegacyRequestQuota,
  mapCursorUsageSummary,
  parseCursorUsageSummary
} from './cursor-usage-mapping'
import { parseUsageRetryAfterMs } from './usage-retry-after'

const DASHBOARD_ORIGIN = 'https://cursor.com'
const CURRENT_PERIOD_USAGE_URL = `${DASHBOARD_ORIGIN}/api/dashboard/get-current-period-usage`
const USAGE_SUMMARY_URL = `${DASHBOARD_ORIGIN}/api/usage-summary`
const LEGACY_USAGE_URL = `${DASHBOARD_ORIGIN}/api/usage`
const API_TIMEOUT_MS = 10_000

const SIGNED_OUT_MESSAGE =
  'No Cursor sign-in on this computer — sign in with Cursor IDE or `cursor-agent login`'
const EXPIRED_MESSAGE = 'Cursor sign-in expired — run `cursor-agent login` again'

function usageSource(session: CursorAuthSession): UsageRateLimitSource {
  return session.source === 'desktop' ? 'web' : 'cli'
}

/**
 * Stable, non-secret fingerprint of the signed-in account. Hashed because this
 * rides `usageMetadata` into the renderer and mobile snapshots, where the raw
 * WorkOS subject would be an account identifier nobody needs to see. Readers
 * only compare it, so a digest is enough.
 */
function accountFingerprint(session: CursorAuthSession): string {
  return createHash('sha256').update(session.token.subject).digest('hex').slice(0, 12)
}

function result(
  status: ProviderRateLimits['status'],
  error: string | null,
  extra: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider: 'cursor',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...extra
  }
}

/**
 * Dashboard routes answer 403 to a bare session cookie — they check the request
 * origin as CSRF defence. Sending what the dashboard itself sends is what they
 * expect; without these headers every /api route fails on a valid session.
 */
function requestHeaders(session: CursorAuthSession): Record<string, string> {
  return {
    Cookie: cursorSessionCookie(session.token),
    Accept: 'application/json',
    Origin: DASHBOARD_ORIGIN,
    Referer: `${DASHBOARD_ORIGIN}/dashboard`
  }
}

type FetchOutcome =
  | { kind: 'data'; data: unknown }
  | { kind: 'result'; result: ProviderRateLimits; httpStatus?: number }

async function fetchDashboardJson(
  url: string,
  session: CursorAuthSession,
  signal?: AbortSignal,
  method: 'GET' | 'POST' = 'GET'
): Promise<FetchOutcome> {
  const source = usageSource(session)
  // Why on failures too: the account-switch guard downstream can only drop a
  // previous account's figures when the fresh result names an account, and a
  // switch whose first refresh 401s or 5xxs is exactly when it must.
  const provenance = accountFingerprint(session)
  const res = await getMainHttpClient().fetch(url, {
    // Keep dashboard redirects visible without forwarding session credentials.
    redirect: 'manual',
    headers: {
      ...requestHeaders(session),
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
    },
    ...(method === 'POST' ? { method, body: '{}' } : {}),
    // The selected account's Cookie must not be replaced by Electron's session jar.
    credentials: 'omit',
    signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
  })
  if (res.status === 401) {
    return {
      kind: 'result',
      result: result('error', EXPIRED_MESSAGE, {
        usageMetadata: {
          source,
          credentialSource: session.source,
          authProvenance: provenance,
          failureKind: 'stale-token'
        }
      })
    }
  }
  if (res.status === 429) {
    const nowMs = Date.now()
    const retryAfterMs = parseUsageRetryAfterMs(res.headers.get('retry-after'), nowMs)
    return {
      kind: 'result',
      result: result('error', 'Cursor usage is rate limited right now', {
        usageMetadata: {
          source,
          credentialSource: session.source,
          authProvenance: provenance,
          failureKind: 'rate-limited',
          ...(retryAfterMs !== null ? { retryAtMs: nowMs + retryAfterMs } : {})
        }
      })
    }
  }
  if (!res.ok) {
    return {
      kind: 'result',
      httpStatus: res.status,
      result: result('error', `Cursor usage request failed (HTTP ${res.status})`, {
        usageMetadata: {
          source,
          credentialSource: session.source,
          authProvenance: provenance,
          failureKind: 'server'
        }
      })
    }
  }
  try {
    return { kind: 'data', data: await res.json() }
  } catch {
    return {
      kind: 'result',
      result: result('error', 'Cursor usage response could not be parsed', {
        usageMetadata: {
          source,
          credentialSource: session.source,
          authProvenance: provenance,
          failureKind: 'parse'
        }
      })
    }
  }
}

function credentialFailure(readResult: CursorAuthReadResult): ProviderRateLimits | null {
  if (readResult.status === 'missing') {
    return result('unavailable', SIGNED_OUT_MESSAGE, {
      usageMetadata: { failureKind: 'missing-credentials' }
    })
  }
  if (readResult.status === 'error') {
    return result('error', readResult.error, {
      usageMetadata: { failureKind: 'missing-credentials' }
    })
  }
  // Why: cursor-agent refreshes its own token on use; Quirky only reads, so a
  // lapsed session is reported instead of spending a request that must 401.
  if (isCursorSessionTokenExpired(readResult.session.token)) {
    return result('error', EXPIRED_MESSAGE, {
      usageMetadata: {
        source: usageSource(readResult.session),
        credentialSource: readResult.session.source,
        authProvenance: accountFingerprint(readResult.session),
        failureKind: 'stale-token'
      }
    })
  }
  return null
}

/**
 * Reads the Cursor plan allowance for the account this machine is signed into.
 * Quirky never runs `cursor-agent login` and never writes Cursor's credentials.
 */
export async function fetchCursorRateLimits(
  options: { signal?: AbortSignal; authReadResult?: CursorAuthReadResult } = {}
): Promise<ProviderRateLimits> {
  const readResult = options.authReadResult ?? (await readCursorAuthSession())
  const failure = credentialFailure(readResult)
  if (failure || readResult.status !== 'ok') {
    return failure ?? result('unavailable', SIGNED_OUT_MESSAGE)
  }
  const session = readResult.session
  const source = usageSource(session)
  const metadata = {
    source,
    credentialSource: session.source,
    authProvenance: accountFingerprint(session)
  }

  try {
    const outcome = await fetchDashboardJson(USAGE_SUMMARY_URL, session, options.signal)
    if (outcome.kind === 'result') {
      return outcome.result
    }
    const mapped = mapCursorUsageSummary(parseCursorUsageSummary(outcome.data))

    const unified = mapped.planType?.startsWith('unified_') === true
    const planPools = mapped.buckets.filter(
      (bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME
    )
    // Weekly seats can leave obsolete zeroes in the summary; don't probe known healthy monthly plans.
    const idlePools =
      !mapped.isUnlimited &&
      planPools.length > 0 &&
      planPools.every((bucket) => bucket.usedPercent === 0)
    if (unified || idlePools) {
      const current = await fetchDashboardJson(
        CURRENT_PERIOD_USAGE_URL,
        session,
        options.signal,
        'POST'
      ).catch((error: unknown) => {
        if (unified || options.signal?.aborted) {
          throw error
        }
        return null
      })
      if (current?.kind === 'result' && unified) {
        const retired =
          current.httpStatus === 404 ||
          current.httpStatus === 405 ||
          current.httpStatus === 501 ||
          current.result.usageMetadata?.failureKind === 'parse'
        if (!retired) {
          return current.result
        }
      }
      if (current?.kind === 'data') {
        const period = mapCursorCurrentPeriodUsage(current.data)
        const duration = period?.monthly?.windowMinutes ?? period?.buckets[0]?.windowMinutes
        if (period && (unified || (duration !== undefined && duration < 27 * 24 * 60))) {
          const onDemand = mapped.buckets.find(
            (bucket) => bucket.name === CURSOR_ON_DEMAND_BUCKET_NAME
          )
          return result('ok', null, {
            ...(period.monthly ? { monthly: period.monthly } : {}),
            buckets: onDemand ? [...period.buckets, onDemand] : period.buckets,
            planType: mapped.planType,
            usageMetadata: metadata
          })
        }
        if (unified) {
          return result('error', 'Cursor current-period usage response could not be parsed', {
            usageMetadata: { ...metadata, failureKind: 'parse' }
          })
        }
      }
    }

    // Why: an unlimited plan has no ceiling to divide by. Publish the plan so the
    // roster still lists the account, with no misleading bar.
    if (mapped.isUnlimited) {
      return result('ok', null, { planType: mapped.planType, usageMetadata: metadata })
    }
    if (mapped.monthly || mapped.buckets.length > 0) {
      return result('ok', null, {
        ...(mapped.monthly ? { monthly: mapped.monthly } : {}),
        ...(mapped.buckets.length > 0 ? { buckets: mapped.buckets } : {}),
        planType: mapped.planType,
        usageMetadata: metadata
      })
    }

    // Why: accounts still on request-quota billing report nothing under
    // individualUsage, so try the older per-model endpoint before concluding
    // the account has no visible quota.
    const legacy = await fetchDashboardJson(
      `${LEGACY_USAGE_URL}?user=${encodeURIComponent(session.token.subject)}`,
      session,
      options.signal
    )
    if (legacy.kind === 'result') {
      return legacy.result
    }
    const legacyWindow = mapCursorLegacyRequestQuota(legacy.data)
    if (legacyWindow) {
      return result('ok', null, {
        monthly: legacyWindow,
        planType: mapped.planType,
        usageMetadata: metadata
      })
    }

    // Why: a 200 with no allowance means the plan exposes no quota (API-key or
    // team-billed accounts). 'unavailable' hides the bar the way Claude does on
    // API-key billing; 'error' would paint a permanent alert for a healthy account.
    return result('unavailable', 'Cursor reported no usage allowance for this account', {
      planType: mapped.planType,
      usageMetadata: { ...metadata, failureKind: 'usage-unavailable' }
    })
  } catch {
    return result('error', 'Cursor usage request failed', {
      usageMetadata: { ...metadata, failureKind: 'network' }
    })
  }
}
