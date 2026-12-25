// Provider-specific OAuth device-code initiation and polling for Codex, Nous, MiniMax, and xAI.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { asRecord } from './mercury-provider-wire'
import {
  MercuryTransportError,
  NOUS_PORTAL_ORIGIN,
  assertTrustedHttpsOrigin,
  assertTrustedNousPortalUrl,
  extractProviderErrorMessage,
  fetchBoundedText,
  parseJwtPayload,
  redactSecrets,
  type MercuryFetch
} from './mercury-upstream'
import {
  CODEX_CLIENT_ID,
  CODEX_ISSUER,
  CODEX_TOKEN_URL,
  MINIMAX_CLIENT_ID,
  MINIMAX_PORTAL,
  MINIMAX_SCOPE,
  NOUS_CLIENT_ID,
  NOUS_SCOPE,
  XAI_CLIENT_ID,
  XAI_ISSUER,
  XAI_SCOPE,
  decodeNousToken,
  decodeStandardToken,
  discoverXaiTokenEndpoint,
  miniMaxExpiryUnix,
  parseJsonRecord,
  postForm,
  strField,
  trimmedField,
  type DeviceProvider,
  type SealedTokenState
} from './mercury-oauth-refresh'

export type { DeviceProvider, SealedTokenState }

export type PendingSecret =
  | { kind: 'openai-codex'; deviceAuthId: string; userCode: string }
  | { kind: 'nous'; deviceCode: string }
  | { kind: 'xai-oauth'; deviceCode: string; tokenEndpoint: string }
  | { kind: 'minimax-oauth'; userCode: string; verifier: string }

export type PendingLogin = {
  id: string
  provider: DeviceProvider
  url: string
  code: string
  secret: PendingSecret
  expiresAtMs: number
  intervalSec: number
  abortController: AbortController
  cancelled: boolean
}

function defaultAccountLabel(provider: DeviceProvider): string {
  switch (provider) {
    case 'openai-codex':
      return 'ChatGPT / Codex'
    case 'nous':
      return 'Nous Portal'
    case 'minimax-oauth':
      return 'MiniMax'
    case 'xai-oauth':
      return 'xAI'
  }
}

function extractLabel(
  provider: DeviceProvider,
  body: Record<string, unknown>,
  accessToken: string
): { label: string; codexAccountId: string | null } {
  const idToken = typeof body.id_token === 'string' ? body.id_token : accessToken
  const payload = parseJwtPayload(idToken) ?? parseJwtPayload(accessToken)
  if (provider === 'openai-codex') {
    const auth = asRecord(payload?.['https://api.openai.com/auth'])
    const profile = asRecord(payload?.['https://api.openai.com/profile'])
    const email = trimmedField(payload, 'email') || trimmedField(profile, 'email')
    const plan = trimmedField(auth, 'chatgpt_plan_type')
    const accountId = trimmedField(auth, 'chatgpt_account_id') || null
    const label = email ? (plan ? `${email} (${plan})` : email) : defaultAccountLabel(provider)
    return { label, codexAccountId: accountId }
  }
  if (provider === 'xai-oauth') {
    const email = trimmedField(payload, 'email')
    return { label: email || defaultAccountLabel(provider), codexAccountId: null }
  }
  return { label: defaultAccountLabel(provider), codexAccountId: null }
}

export async function initiateDeviceFlow(
  provider: DeviceProvider,
  fetchFn: MercuryFetch,
  nowMs: number
): Promise<{
  url: string
  code: string
  secret: PendingSecret
  ttlSec: number
  intervalSec: number
}> {
  const nowSec = Math.floor(nowMs / 1000)
  switch (provider) {
    case 'openai-codex': {
      const res = await fetchBoundedText(
        fetchFn,
        `${CODEX_ISSUER}/api/accounts/deviceauth/usercode`,
        {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ client_id: CODEX_CLIENT_ID })
        }
      )
      if (res.status === 429) {
        throw new Error('OpenAI is rate-limiting sign-in requests. Wait a minute and try again.')
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(extractProviderErrorMessage(res.status, res.text))
      }
      const body = parseJsonRecord(res.text)
      const code = strField(body, 'user_code')
      const deviceAuthId = strField(body, 'device_auth_id')
      if (!code || !deviceAuthId) {
        throw new Error('OpenAI sign-in returned an incomplete device code.')
      }
      const rawInterval =
        typeof body.interval === 'number'
          ? body.interval
          : typeof body.interval === 'string'
            ? Number.parseInt(body.interval, 10)
            : 5
      return {
        url: `${CODEX_ISSUER}/codex/device`,
        code,
        secret: { kind: 'openai-codex', deviceAuthId, userCode: code },
        ttlSec: 15 * 60,
        intervalSec: Math.max(3, Number.isFinite(rawInterval) ? rawInterval : 5)
      }
    }
    case 'nous': {
      const res = await postForm(fetchFn, `${NOUS_PORTAL_ORIGIN}/api/oauth/device/code`, {
        client_id: NOUS_CLIENT_ID,
        scope: NOUS_SCOPE
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(extractProviderErrorMessage(res.status, res.text))
      }
      const body = parseJsonRecord(res.text)
      const rawUrl =
        strField(body, 'verification_uri_complete') || strField(body, 'verification_uri')
      const code = strField(body, 'user_code')
      const deviceCode = strField(body, 'device_code')
      if (!rawUrl || !code || !deviceCode) {
        throw new Error('Nous sign-in returned an incomplete device code.')
      }
      return {
        url: assertTrustedNousPortalUrl(rawUrl),
        code,
        secret: { kind: 'nous', deviceCode },
        ttlSec: Math.min(3600, typeof body.expires_in === 'number' ? body.expires_in : 600),
        intervalSec: Math.min(
          60,
          Math.max(1, typeof body.interval === 'number' ? body.interval : 5)
        )
      }
    }
    case 'xai-oauth': {
      const res = await postForm(fetchFn, `${XAI_ISSUER}/oauth2/device/code`, {
        client_id: XAI_CLIENT_ID,
        scope: XAI_SCOPE
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(extractProviderErrorMessage(res.status, res.text))
      }
      const body = parseJsonRecord(res.text)
      const rawUrl =
        strField(body, 'verification_uri_complete') || strField(body, 'verification_uri')
      const code = strField(body, 'user_code')
      const deviceCode = strField(body, 'device_code')
      if (!rawUrl || !code || !deviceCode) {
        throw new Error('xAI sign-in returned an incomplete device code.')
      }
      const tokenEndpoint = await discoverXaiTokenEndpoint(fetchFn)
      return {
        url: assertTrustedHttpsOrigin(rawUrl, 'x.ai', true),
        code,
        secret: { kind: 'xai-oauth', deviceCode, tokenEndpoint },
        ttlSec: Math.min(3600, typeof body.expires_in === 'number' ? body.expires_in : 600),
        intervalSec: Math.max(1, typeof body.interval === 'number' ? body.interval : 5)
      }
    }
    case 'minimax-oauth': {
      const verifier = randomBytes(32).toString('base64url')
      const state = randomBytes(16).toString('base64url')
      const res = await postForm(
        fetchFn,
        `${MINIMAX_PORTAL}/oauth/code`,
        {
          response_type: 'code',
          client_id: MINIMAX_CLIENT_ID,
          scope: MINIMAX_SCOPE,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          state
        },
        { headers: { 'x-request-id': randomUUID() }, followHttpsSuffix: 'minimax.io' }
      )
      if (res.status < 200 || res.status >= 300) {
        throw new Error(extractProviderErrorMessage(res.status, res.text))
      }
      const body = parseJsonRecord(res.text)
      if (body.state !== state) {
        throw new Error('MiniMax sign-in state mismatch.')
      }
      const rawUrl = strField(body, 'verification_uri')
      const code = strField(body, 'user_code')
      if (!rawUrl || !code) {
        throw new Error('MiniMax sign-in returned an incomplete device code.')
      }
      const rawInterval = typeof body.interval === 'number' ? body.interval : 2
      return {
        url: assertTrustedHttpsOrigin(rawUrl, 'minimax.io', true),
        code,
        secret: { kind: 'minimax-oauth', userCode: code, verifier },
        ttlSec: Math.min(
          3600,
          Math.max(60, miniMaxExpiryUnix(body.expired_in ?? 600, nowSec) - nowSec)
        ),
        intervalSec: Math.max(1, rawInterval > 100 ? Math.floor(rawInterval / 1000) : rawInterval)
      }
    }
  }
}

async function settlePoll(
  request: ReturnType<typeof fetchBoundedText>
): Promise<Awaited<typeof request> | 'retry'> {
  try {
    const res = await request
    return res.status === 429 || res.status >= 500 ? 'retry' : res
  } catch (error) {
    if (error instanceof MercuryTransportError) {
      return 'retry'
    }
    throw error
  }
}

export async function pollDeviceFlow(
  login: PendingLogin,
  fetchFn: MercuryFetch,
  nowMs: () => number,
  sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>
): Promise<{ tokenState: SealedTokenState; label: string; codexAccountId: string | null }> {
  let intervalSec = login.intervalSec
  const signal = login.abortController.signal
  const backOff = (): void => {
    intervalSec = Math.min(60, intervalSec + 5)
  }
  while (true) {
    const remainingMs = login.expiresAtMs - nowMs()
    if (remainingMs <= 0) {
      throw new Error('The sign-in code expired.')
    }
    if (signal.aborted) {
      throw new Error('Sign-in cancelled.')
    }
    await sleepFn(Math.min(intervalSec * 1000, remainingMs), signal)
    if (login.cancelled || signal.aborted) {
      throw new Error('Sign-in cancelled.')
    }
    const nowSec = Math.floor(nowMs() / 1000)
    switch (login.secret.kind) {
      case 'openai-codex': {
        const pollRes = await settlePoll(
          fetchBoundedText(
            fetchFn,
            `${CODEX_ISSUER}/api/accounts/deviceauth/token`,
            {
              method: 'POST',
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({
                device_auth_id: login.secret.deviceAuthId,
                user_code: login.secret.userCode
              })
            },
            { signal }
          )
        )
        if (pollRes === 'retry') {
          backOff()
          continue
        }
        if (pollRes.status === 403 || pollRes.status === 404) {
          continue
        }
        if (pollRes.status < 200 || pollRes.status >= 300) {
          throw new Error(extractProviderErrorMessage(pollRes.status, pollRes.text))
        }
        const authCode = parseJsonRecord(pollRes.text)
        const code = strField(authCode, 'authorization_code')
        const verifier = strField(authCode, 'code_verifier')
        if (!code || !verifier) {
          throw new Error('OpenAI sign-in returned an incomplete authorization code.')
        }
        const tokenRes = await postForm(
          fetchFn,
          CODEX_TOKEN_URL,
          {
            grant_type: 'authorization_code',
            code,
            redirect_uri: `${CODEX_ISSUER}/deviceauth/callback`,
            client_id: CODEX_CLIENT_ID,
            code_verifier: verifier
          },
          { signal }
        )
        if (tokenRes.status < 200 || tokenRes.status >= 300) {
          throw new Error(
            redactSecrets(
              `OpenAI token exchange failed: ${extractProviderErrorMessage(tokenRes.status, tokenRes.text, [verifier, code])}`,
              [verifier, code]
            )
          )
        }
        const tokens = parseJsonRecord(tokenRes.text)
        const tokenState = decodeStandardToken(tokens, null, nowSec)
        const info = extractLabel('openai-codex', tokens, tokenState.accessToken)
        return { tokenState, label: info.label, codexAccountId: info.codexAccountId }
      }
      case 'nous': {
        const res = await settlePoll(
          postForm(
            fetchFn,
            `${NOUS_PORTAL_ORIGIN}/api/oauth/token`,
            {
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
              client_id: NOUS_CLIENT_ID,
              device_code: login.secret.deviceCode
            },
            { signal }
          )
        )
        if (res === 'retry') {
          backOff()
          continue
        }
        const body = parseJsonRecord(res.text)
        if (res.status >= 200 && res.status < 300) {
          return {
            tokenState: decodeNousToken(body, null, nowSec),
            label: defaultAccountLabel('nous'),
            codexAccountId: null
          }
        }
        if (body.error === 'authorization_pending') {
          continue
        }
        if (body.error === 'slow_down') {
          backOff()
          continue
        }
        if (body.error === 'access_denied') {
          throw new Error('Nous sign-in was declined.')
        }
        if (body.error === 'expired_token') {
          throw new Error('Nous sign-in code expired.')
        }
        throw new Error(extractProviderErrorMessage(res.status, res.text))
      }
      case 'xai-oauth': {
        const res = await settlePoll(
          postForm(
            fetchFn,
            login.secret.tokenEndpoint,
            {
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
              client_id: XAI_CLIENT_ID,
              device_code: login.secret.deviceCode
            },
            { signal }
          )
        )
        if (res === 'retry') {
          backOff()
          continue
        }
        const body = parseJsonRecord(res.text)
        if (res.status >= 200 && res.status < 300) {
          const tokenState = decodeStandardToken(body, null, nowSec, login.secret.tokenEndpoint)
          const info = extractLabel('xai-oauth', body, tokenState.accessToken)
          return { tokenState, label: info.label, codexAccountId: null }
        }
        if (body.error === 'authorization_pending') {
          continue
        }
        if (body.error === 'slow_down') {
          backOff()
          continue
        }
        if (body.error === 'access_denied') {
          throw new Error('xAI sign-in was declined.')
        }
        if (body.error === 'expired_token') {
          throw new Error('The xAI sign-in code expired.')
        }
        throw new Error(extractProviderErrorMessage(res.status, res.text))
      }
      case 'minimax-oauth': {
        const res = await settlePoll(
          postForm(
            fetchFn,
            `${MINIMAX_PORTAL}/oauth/token`,
            {
              grant_type: 'urn:ietf:params:oauth:grant-type:user_code',
              client_id: MINIMAX_CLIENT_ID,
              user_code: login.secret.userCode,
              code_verifier: login.secret.verifier
            },
            { followHttpsSuffix: 'minimax.io', signal }
          )
        )
        if (res === 'retry') {
          backOff()
          continue
        }
        if (res.status < 200 || res.status >= 300) {
          throw new Error(
            extractProviderErrorMessage(res.status, res.text, [login.secret.verifier])
          )
        }
        const body = parseJsonRecord(res.text)
        if (body.status === 'success') {
          const accessToken = trimmedField(body, 'access_token')
          if (!accessToken || typeof body.expired_in !== 'number') {
            throw new Error('MiniMax returned an incomplete token response.')
          }
          return {
            tokenState: {
              accessToken,
              refreshToken: trimmedField(body, 'refresh_token'),
              expiresAt: miniMaxExpiryUnix(body.expired_in, nowSec)
            },
            label: defaultAccountLabel('minimax-oauth'),
            codexAccountId: null
          }
        }
        if (body.status === 'error') {
          throw new Error('MiniMax reported an error. Try again later.')
        }
      }
    }
  }
}
