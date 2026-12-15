// Token decoding and refresh requests for Avatar-owned OAuth accounts.

import { randomUUID } from 'node:crypto'
import { asRecord } from './mercury-provider-wire'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  NOUS_INFERENCE_URL,
  NOUS_PORTAL_ORIGIN,
  assertTrustedHttpsOrigin,
  assertTrustedNousInferenceUrl,
  extractProviderErrorMessage,
  fetchBoundedText,
  jwtExpiryUnix,
  redactSecrets,
  type MercuryFetch
} from './mercury-upstream'

const QWEN_CLIENT_ID = 'f0304373b74a44d2b584a3fb70ca9e56'
const QWEN_TOKEN_URL = 'https://chat.qwen.ai/api/v1/oauth2/token'
const MAX_QWEN_CREDS_BYTES = 1024 * 1024

let qwenRefreshChain: Promise<unknown> = Promise.resolve()

function serializeQwenRefresh<T>(operation: () => Promise<T>): Promise<T> {
  const next = qwenRefreshChain.then(operation, operation)
  qwenRefreshChain = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
export const CODEX_ISSUER = 'https://auth.openai.com'
export const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'
export const NOUS_CLIENT_ID = 'hermes-cli'
export const NOUS_SCOPE = 'inference:invoke'
export const XAI_ISSUER = 'https://auth.x.ai'
export const XAI_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
export const XAI_SCOPE = 'openid profile email offline_access grok-cli:access api:access'
export const MINIMAX_CLIENT_ID = '78257093-7e40-4613-99e0-527b14b39113'
export const MINIMAX_SCOPE = 'group_id profile model.completion'
export const MINIMAX_PORTAL = 'https://api.minimax.io'

export type DeviceProvider = 'openai-codex' | 'nous' | 'minimax-oauth' | 'xai-oauth'

export type SealedTokenState = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  scope?: string
  inferenceBaseUrl?: string
  tokenEndpoint?: string
}

export function parseJsonRecord(text: string): Record<string, unknown> {
  return asRecord(JSON.parse(text)) ?? {}
}

export function strField(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key]
  return typeof value === 'string' ? value : ''
}

export function trimmedField(record: Record<string, unknown> | null, key: string): string {
  return strField(record, key).trim()
}

export function postForm(
  fetchFn: MercuryFetch,
  url: string,
  params: Record<string, string>,
  options: {
    headers?: Record<string, string>
    followHttpsSuffix?: string
    signal?: AbortSignal
  } = {}
): Promise<{ status: number; headers: Headers; text: string }> {
  return fetchBoundedText(
    fetchFn,
    url,
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        ...options.headers
      },
      body: new URLSearchParams(params).toString()
    },
    { followHttpsSuffix: options.followHttpsSuffix, signal: options.signal }
  )
}

export function miniMaxExpiryUnix(value: unknown, nowSec: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return nowSec + 3600
  }
  if (value > 1_000_000_000_000) {
    return Math.floor(value / 1000)
  }
  return value > 1_000_000_000 ? Math.floor(value) : nowSec + Math.floor(value)
}

export async function discoverXaiTokenEndpoint(fetchFn: MercuryFetch): Promise<string> {
  const res = await fetchBoundedText(fetchFn, `${XAI_ISSUER}/.well-known/openid-configuration`, {
    method: 'GET',
    headers: { accept: 'application/json' }
  })
  if (res.status < 200 || res.status >= 300) {
    throw new Error(extractProviderErrorMessage(res.status, res.text))
  }
  const endpoint = strField(parseJsonRecord(res.text), 'token_endpoint')
  if (!endpoint) {
    throw new Error('xAI discovery returned no token endpoint.')
  }
  return assertTrustedHttpsOrigin(endpoint, 'x.ai', false)
}

export function decodeStandardToken(
  body: Record<string, unknown>,
  previous: SealedTokenState | null,
  nowSec: number,
  tokenEndpoint?: string
): SealedTokenState {
  const accessToken = trimmedField(body, 'access_token')
  if (!accessToken) {
    throw new Error('The provider returned no access token.')
  }
  const refreshToken = trimmedField(body, 'refresh_token') || (previous?.refreshToken ?? '')
  const expiresAt =
    typeof body.expires_in === 'number' && Number.isFinite(body.expires_in)
      ? nowSec + Math.floor(body.expires_in)
      : (jwtExpiryUnix(accessToken) ?? nowSec + 3600)
  const endpoint = tokenEndpoint ?? previous?.tokenEndpoint
  return { accessToken, refreshToken, expiresAt, ...(endpoint ? { tokenEndpoint: endpoint } : {}) }
}

export function decodeNousToken(
  body: Record<string, unknown>,
  previous: SealedTokenState | null,
  nowSec: number
): SealedTokenState {
  const scope = trimmedField(body, 'scope') || (previous?.scope ?? NOUS_SCOPE)
  if (!scope.split(/\s+/).includes(NOUS_SCOPE)) {
    throw new Error('Nous has not granted inference permission.')
  }
  const accessToken = trimmedField(body, 'access_token')
  if (!accessToken) {
    throw new Error('Nous Portal returned no access token.')
  }
  const expiresIn =
    typeof body.expires_in === 'number' &&
    Number.isFinite(body.expires_in) &&
    body.expires_in >= 1 &&
    body.expires_in <= 31_536_000
      ? Math.floor(body.expires_in)
      : null
  if (expiresIn === null) {
    throw new Error('Invalid Nous Portal token lifetime.')
  }
  const rawBase =
    trimmedField(body, 'inference_base_url') || (previous?.inferenceBaseUrl ?? NOUS_INFERENCE_URL)
  return {
    accessToken,
    refreshToken: trimmedField(body, 'refresh_token') || (previous?.refreshToken ?? ''),
    expiresAt: nowSec + expiresIn,
    scope,
    inferenceBaseUrl: assertTrustedNousInferenceUrl(rawBase)
  }
}

export async function refreshDeviceToken(
  provider: DeviceProvider,
  previous: SealedTokenState,
  fetchFn: MercuryFetch,
  nowMs: number
): Promise<SealedTokenState> {
  const nowSec = Math.floor(nowMs / 1000)
  const secrets = [previous.refreshToken, previous.accessToken]
  switch (provider) {
    case 'openai-codex': {
      const res = await postForm(fetchFn, CODEX_TOKEN_URL, {
        grant_type: 'refresh_token',
        refresh_token: previous.refreshToken,
        client_id: CODEX_CLIENT_ID
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          redactSecrets(`Token refresh returned HTTP ${res.status}. Sign in again.`, secrets)
        )
      }
      return decodeStandardToken(parseJsonRecord(res.text), previous, nowSec)
    }
    case 'nous': {
      const res = await postForm(fetchFn, `${NOUS_PORTAL_ORIGIN}/api/oauth/token`, {
        grant_type: 'refresh_token',
        client_id: NOUS_CLIENT_ID,
        refresh_token: previous.refreshToken
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          redactSecrets(`Nous token refresh returned HTTP ${res.status}. Sign in again.`, secrets)
        )
      }
      return decodeNousToken(parseJsonRecord(res.text), previous, nowSec)
    }
    case 'xai-oauth': {
      const endpoint = previous.tokenEndpoint
        ? assertTrustedHttpsOrigin(previous.tokenEndpoint, 'x.ai', false)
        : await discoverXaiTokenEndpoint(fetchFn)
      const res = await postForm(fetchFn, endpoint, {
        grant_type: 'refresh_token',
        client_id: XAI_CLIENT_ID,
        refresh_token: previous.refreshToken
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          redactSecrets(`xAI token refresh returned HTTP ${res.status}. Sign in again.`, secrets)
        )
      }
      return decodeStandardToken(parseJsonRecord(res.text), previous, nowSec, endpoint)
    }
    case 'minimax-oauth': {
      const res = await postForm(
        fetchFn,
        `${MINIMAX_PORTAL}/oauth/token`,
        {
          grant_type: 'refresh_token',
          client_id: MINIMAX_CLIENT_ID,
          refresh_token: previous.refreshToken
        },
        { followHttpsSuffix: 'minimax.io' }
      )
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          redactSecrets(
            `MiniMax token refresh returned HTTP ${res.status}. Sign in again.`,
            secrets
          )
        )
      }
      const body = parseJsonRecord(res.text)
      const accessToken = trimmedField(body, 'access_token')
      if (!accessToken) {
        throw new Error('MiniMax returned no access token.')
      }
      return {
        accessToken,
        refreshToken: trimmedField(body, 'refresh_token') || previous.refreshToken,
        expiresAt: miniMaxExpiryUnix(body.expired_in ?? 3600, nowSec)
      }
    }
  }
}

export type ResolveQwenCliOptions = {
  verifyCreds?: (creds: Record<string, unknown>) => void
  onRefreshed?: (
    previousCreds: Record<string, unknown>,
    updatedCreds: Record<string, unknown>
  ) => void
}

export async function resolveQwenCliToken(
  path: string | null,
  fetchFn: MercuryFetch,
  nowMs: () => number,
  options?: ResolveQwenCliOptions
): Promise<string> {
  if (!path) {
    throw new Error('Sign in with the Qwen CLI first (run `qwen` in the terminal).')
  }
  const readCurrent = (): { creds: Record<string, unknown>; accessToken: string | null } => {
    let creds: Record<string, unknown> | null = null
    try {
      const raw = readFileSync(path, 'utf8')
      if (Buffer.byteLength(raw, 'utf8') <= MAX_QWEN_CREDS_BYTES) {
        creds = asRecord(JSON.parse(raw))
      }
    } catch {
      creds = null
    }
    if (!creds) {
      throw new Error('Sign in with the Qwen CLI first (run `qwen` in the terminal).')
    }
    options?.verifyCreds?.(creds)
    const nowSec = Math.floor(nowMs() / 1000)
    const expiryMs =
      typeof creds.expiry_date === 'number' && Number.isFinite(creds.expiry_date)
        ? creds.expiry_date
        : 0
    const accessToken = trimmedField(creds, 'access_token')
    return {
      creds,
      accessToken: expiryMs / 1000 > nowSec + 120 && accessToken ? accessToken : null
    }
  }

  const initial = readCurrent()
  if (initial.accessToken) {
    return initial.accessToken
  }
  return serializeQwenRefresh(async () => {
    const latest = readCurrent()
    if (latest.accessToken) {
      return latest.accessToken
    }
    const refreshToken = trimmedField(latest.creds, 'refresh_token')
    if (!refreshToken) {
      throw new Error('The Qwen session expired. Run `qwen` to sign in again.')
    }
    const res = await postForm(fetchFn, QWEN_TOKEN_URL, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: QWEN_CLIENT_ID
    })
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        redactSecrets(
          `Qwen token refresh failed: ${extractProviderErrorMessage(res.status, res.text, [refreshToken])}`,
          [refreshToken]
        )
      )
    }
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asRecord(JSON.parse(res.text))
    } catch {
      parsed = null
    }
    const newAccess = trimmedField(parsed, 'access_token')
    if (!newAccess) {
      throw new Error('Qwen returned no access token.')
    }
    if (!existsSync(path)) {
      throw new Error('Qwen credentials were removed while refreshing.')
    }
    readCurrent()
    const expiresIn =
      typeof parsed?.expires_in === 'number' && Number.isFinite(parsed.expires_in)
        ? parsed.expires_in
        : 3600
    const updated: Record<string, unknown> = {
      ...latest.creds,
      access_token: newAccess,
      expiry_date: (Math.floor(nowMs() / 1000) + expiresIn) * 1000
    }
    const nextRefresh = trimmedField(parsed, 'refresh_token')
    if (nextRefresh) {
      updated.refresh_token = nextRefresh
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const temporary = `${path}.${randomUUID()}`
    writeFileSync(temporary, JSON.stringify(updated, null, 2), { mode: 0o600 })
    renameSync(temporary, path)
    options?.onRefreshed?.(latest.creds, updated)
    return newAccess
  })
}
