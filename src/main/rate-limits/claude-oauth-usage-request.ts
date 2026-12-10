import type { ProviderRateLimits, RateLimitWindow } from '../../shared/rate-limit-types'
import { createHash } from 'node:crypto'
import { BoundedMap } from '../../shared/bounded-map'
import type { NetworkProxySettings } from '../../shared/network-proxy'
import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'
import { getMainHttpClient } from '../network/http-client'
import { abortSignalWithTimeout } from '../lib/abort-signal-with-timeout'
import {
  ClaudeUsageRequestError,
  createOAuthUsageError,
  OAuthUsageError
} from './claude-oauth-usage-error'
import { mapClaudeUsageWindow, type ClaudeUsageWindowInput } from './claude-usage-window'
import { abortedClaudeRateLimitResult } from './claude-usage-result'
import { readClaudeSettingsProxy } from './claude-settings-proxy'
import {
  mapClaudeExtraUsage,
  mapClaudeSpendLimitWindow,
  type ClaudeOAuthExtraUsage,
  type ClaudeOAuthSpend
} from './claude-usage-credits'

const OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const API_TIMEOUT_MS = 10_000
const proxyRetryAt = new BoundedMap<string, number>({ maxEntries: 32 })

type ClaudeUsageAccount = { configDir: string; networkProxySettings?: NetworkProxySettings }

type OAuthUsageLimit = {
  kind?: string
  percent?: number
  resets_at?: string | number
  is_active?: boolean
  scope?: { model?: { display_name?: string } | null } | null
}

type OAuthUsageResponse = {
  five_hour?: ClaudeUsageWindowInput
  seven_day?: ClaudeUsageWindowInput
  fable_weekly?: ClaudeUsageWindowInput
  fable_seven_day?: ClaudeUsageWindowInput
  seven_day_fable?: ClaudeUsageWindowInput
  spend?: ClaudeOAuthSpend
  extra_usage?: ClaudeOAuthExtraUsage
  limits?: OAuthUsageLimit[] | null
}

async function ensureProxyFromEnvironment(): Promise<void> {
  await ensureElectronProxyFromEnvironment({
    probeUrl: OAUTH_USAGE_URL
  }).catch(() => {})
}

function mapFableWeeklyWindow(data: OAuthUsageResponse): RateLimitWindow | null {
  const scoped = Array.isArray(data.limits)
    ? data.limits.find(
        (limit) =>
          limit?.kind === 'weekly_scoped' &&
          Number.isFinite(limit.percent) &&
          limit.scope?.model?.display_name?.trim().toLowerCase() === 'fable'
      )
    : undefined
  return (
    mapClaudeUsageWindow(
      scoped ? { used_percentage: scoped.percent, resets_at: scoped.resets_at } : undefined,
      10080
    ) ??
    mapClaudeUsageWindow(data.fable_weekly, 10080) ??
    mapClaudeUsageWindow(data.fable_seven_day, 10080) ??
    mapClaudeUsageWindow(data.seven_day_fable, 10080)
  )
}

async function requestUsage(
  token: string,
  signal: AbortSignal | undefined,
  account: ClaudeUsageAccount | undefined
): Promise<Response> {
  const client = getMainHttpClient()
  const headers = {
    Authorization: `Bearer ${token}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'User-Agent': 'claude-code/2.1.0'
  }
  if (account && client.fetchThroughProxy) {
    const proxy = await readClaudeSettingsProxy(account.configDir, account.networkProxySettings)
    signal?.throwIfAborted()
    if (proxy) {
      const key = createHash('sha256')
        .update(`${proxy.httpProxyUrl}\0${proxy.httpProxyBypassRules}`)
        .digest('hex')
      if ((proxyRetryAt.get(key) ?? 0) <= Date.now()) {
        try {
          const response = await client.fetchThroughProxy(proxy, OAUTH_USAGE_URL, {
            headers,
            credentials: 'omit',
            signal: abortSignalWithTimeout(signal, 3_000)
          })
          proxyRetryAt.delete(key)
          return response
        } catch {
          signal?.throwIfAborted()
          proxyRetryAt.set(key, Date.now() + 5 * 60_000)
        }
      }
    }
  }
  await ensureProxyFromEnvironment()
  signal?.throwIfAborted()
  return client.fetch(OAUTH_USAGE_URL, {
    headers,
    signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
  })
}

export async function fetchClaudeOAuthUsage(
  token: string,
  signal?: AbortSignal,
  account?: ClaudeUsageAccount
): Promise<ProviderRateLimits> {
  if (signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  let data: OAuthUsageResponse
  try {
    const response = await requestUsage(token, signal, account)
    if (!response.ok) {
      throw await createOAuthUsageError(response)
    }

    data = await response.json()
  } catch (error) {
    if (signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    throw error instanceof OAuthUsageError ? error : new ClaudeUsageRequestError(error)
  }
  if (signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  const session = mapClaudeUsageWindow(data.five_hour, 300)
  const weekly = mapClaudeUsageWindow(data.seven_day, 10080)
  const extraUsage = mapClaudeExtraUsage(data)
  return {
    provider: 'claude',
    session,
    weekly,
    fableWeekly: mapFableWeeklyWindow(data),
    // With plan windows, spend is overage rather than the seat's primary limit.
    ...(session || weekly
      ? {}
      : { monthly: mapClaudeSpendLimitWindow(extraUsage, data.extra_usage) }),
    extraUsage,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}
