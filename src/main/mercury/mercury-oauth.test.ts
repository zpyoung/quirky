import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SecretStore } from '../../shared/secret-store'
import { MercuryAccountsUnreadableError, MercuryOAuthManager } from './mercury-oauth'
import { resolveQwenCliToken } from './mercury-oauth-refresh'
import {
  MercuryCredentialProtectionError,
  MercuryProviderCredentials
} from './mercury-provider-credentials'

function sealingStore(sealed = true): SecretStore {
  return {
    isEncryptionAvailable: () => sealed,
    describeProtectionGap: () => (sealed ? null : 'no keychain'),
    encryptString: (text) =>
      Buffer.from(Buffer.from(text).toString('base64').split('').toReversed().join('')),
    decryptString: (cipher) =>
      Buffer.from(cipher.toString().split('').toReversed().join(''), 'base64').toString()
  }
}

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mercury-oauth-'))
  roots.push(dir)
  return dir
}

describe('MercuryOAuthManager device flows and isolated storage', () => {
  it('completes Codex device login, seals credentials, and avoids double-spending rotating refresh tokens', async () => {
    const root = await tempRoot()
    let clock = 1_700_000_000_000
    let pollCount = 0
    let refreshCount = 0
    const idPayload = Buffer.from(
      JSON.stringify({
        email: 'alice@example.com',
        'https://api.openai.com/auth': {
          chatgpt_plan_type: 'plus',
          chatgpt_account_id: 'acct_alice'
        }
      })
    ).toString('base64url')

    const creds = new MercuryProviderCredentials(
      root,
      () => sealingStore(true),
      () => clock
    )
    const oauth = new MercuryOAuthManager(
      creds,
      root,
      async (url, init) => {
        if (url === 'https://auth.openai.com/api/accounts/deviceauth/usercode') {
          return new Response(
            JSON.stringify({ device_auth_id: 'dev-1', user_code: 'ABCD-1234', interval: 1 }),
            { status: 200 }
          )
        }
        if (url === 'https://auth.openai.com/api/accounts/deviceauth/token') {
          pollCount += 1
          if (pollCount === 1) {
            return new Response('pending', { status: 404 })
          }
          return new Response(
            JSON.stringify({ authorization_code: 'auth-code-1', code_verifier: 'ver-1' }),
            { status: 200 }
          )
        }
        if (url === 'https://auth.openai.com/oauth/token') {
          const body = new URLSearchParams(String(init?.body ?? ''))
          if (body.get('grant_type') === 'authorization_code') {
            return new Response(
              JSON.stringify({
                access_token: 'codex-access-1',
                refresh_token: 'codex-refresh-1',
                expires_in: 3600,
                id_token: `h.${idPayload}.s`
              }),
              { status: 200 }
            )
          }
          expect(body.get('grant_type')).toBe('refresh_token')
          expect(body.get('refresh_token')).toBe('codex-refresh-1')
          refreshCount += 1
          await Promise.resolve()
          return new Response(
            JSON.stringify({
              access_token: 'codex-access-2',
              refresh_token: 'codex-refresh-2',
              expires_in: 3600
            }),
            { status: 200 }
          )
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
      () => clock,
      async () => {}
    )

    const login = await oauth.beginLogin('openai-codex')
    expect(login.url).toBe('https://auth.openai.com/codex/device')
    expect(login.code).toBe('ABCD-1234')
    expect(Object.keys(login).sort()).toEqual(['code', 'id', 'url'])

    const account = await oauth.finishLogin(login.id)
    expect(account.label).toBe('alice@example.com (plus)')
    expect(oauth.listAccounts('openai-codex')).toEqual([account])

    const accountsJson = await readFile(join(root, 'mercury-accounts.json'), 'utf8')
    expect(accountsJson).not.toContain('codex-access-1')
    expect(accountsJson).not.toContain('codex-refresh-1')

    clock += 3550 * 1000
    const [first, second] = await Promise.all([
      oauth.resolveAvatarCredential('openai-codex', account.id),
      oauth.resolveAvatarCredential('openai-codex', account.id)
    ])
    expect(first?.accessToken).toBe('codex-access-2')
    expect(second?.accessToken).toBe('codex-access-2')
    expect(refreshCount).toBe(1)
  })

  it('completes MiniMax PKCE flow across trusted *.minimax.io 307 redirects and normalizes expiry', async () => {
    const root = await tempRoot()
    let clock = 1_700_000_000_000
    const creds = new MercuryProviderCredentials(
      root,
      () => sealingStore(true),
      () => clock
    )
    const oauth = new MercuryOAuthManager(
      creds,
      root,
      async (url, init) => {
        if (url === 'https://api.minimax.io/oauth/code') {
          return new Response(null, {
            status: 307,
            headers: { location: 'https://account.minimax.io/oauth/code' }
          })
        }
        if (url === 'https://account.minimax.io/oauth/code') {
          const form = new URLSearchParams(String(init?.body ?? ''))
          expect(form.get('code_challenge_method')).toBe('S256')
          return new Response(
            JSON.stringify({
              state: form.get('state'),
              verification_uri: 'https://account.minimax.io/device',
              user_code: 'MM-999',
              expired_in: (clock / 1000 + 600) * 1000,
              interval: 1500
            }),
            { status: 200 }
          )
        }
        if (url === 'https://api.minimax.io/oauth/token') {
          return new Response(
            JSON.stringify({
              status: 'success',
              access_token: 'mm-access',
              refresh_token: 'mm-refresh',
              expired_in: 3600
            }),
            { status: 200 }
          )
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
      () => clock,
      async () => {}
    )

    const login = await oauth.beginLogin('minimax-oauth')
    expect(login.url).toBe('https://account.minimax.io/device')
    const account = await oauth.finishLogin(login.id)
    expect(account.label).toBe('MiniMax')
    const resolved = await oauth.resolveAvatarCredential('minimax-oauth', account.id)
    expect(resolved?.accessToken).toBe('mm-access')
  })

  it('validates Nous scope/origin and xAI OIDC discovery, and handles cancelLogin cleanly', async () => {
    let waitForCancellation = false
    const polling = Promise.withResolvers<void>()
    const root = await tempRoot()
    const clock = 1_700_000_000_000
    const creds = new MercuryProviderCredentials(
      root,
      () => sealingStore(true),
      () => clock
    )
    const oauth = new MercuryOAuthManager(
      creds,
      root,
      async (url) => {
        if (url === 'https://portal.nousresearch.com/api/oauth/device/code') {
          return new Response(
            JSON.stringify({
              verification_uri_complete: 'https://portal.nousresearch.com/device?c=1',
              user_code: 'NOUS-1',
              device_code: 'dev-nous'
            }),
            { status: 200 }
          )
        }
        if (url === 'https://portal.nousresearch.com/api/oauth/token') {
          return new Response(
            JSON.stringify({
              access_token: 'nous-tok',
              refresh_token: 'nous-ref',
              expires_in: 3600,
              scope: 'inference:invoke',
              inference_base_url: 'https://welcome-api.nousresearch.com/v1'
            }),
            { status: 200 }
          )
        }
        if (url === 'https://auth.x.ai/oauth2/device/code') {
          return new Response(
            JSON.stringify({
              verification_uri: 'https://accounts.x.ai/device',
              user_code: 'XAI-1',
              device_code: 'dev-xai'
            }),
            { status: 200 }
          )
        }
        if (url === 'https://auth.x.ai/.well-known/openid-configuration') {
          return new Response(
            JSON.stringify({ token_endpoint: 'https://auth.x.ai/oauth2/token' }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400 })
      },
      () => clock,
      async (ms, signal) => {
        if (signal?.aborted) {
          throw new Error('Sign-in cancelled.')
        }
        if (waitForCancellation && ms > 0 && signal) {
          const { promise, reject } = Promise.withResolvers<void>()
          polling.resolve()
          signal.addEventListener('abort', () => reject(new Error('Sign-in cancelled.')), {
            once: true
          })
          return promise
        }
      }
    )

    const nousLogin = await oauth.beginLogin('nous')
    const nousAccount = await oauth.finishLogin(nousLogin.id)
    const resolvedNous = await oauth.resolveAvatarCredential('nous', nousAccount.id)
    expect(resolvedNous?.inferenceBaseUrl).toBe('https://welcome-api.nousresearch.com/v1')

    const xaiLogin = await oauth.beginLogin('xai-oauth')
    waitForCancellation = true
    const finishPromise = oauth.finishLogin(xaiLogin.id)
    await polling.promise
    oauth.cancelLogin(xaiLogin.id)
    await expect(finishPromise).rejects.toThrow(/cancelled/i)

    await expect(oauth.beginLogin('qwen-oauth')).rejects.toThrow(/Qwen CLI/i)
  })

  it('does not restore a disconnected account after an in-flight refresh, redacts secrets, and fails closed without keychain', async () => {
    const root = await tempRoot()
    let clock = 1_700_000_000_000
    const unsealedCreds = new MercuryProviderCredentials(
      root,
      () => sealingStore(false),
      () => clock
    )
    const unsealedOAuth = new MercuryOAuthManager(
      unsealedCreds,
      root,
      async () => new Response('{}', { status: 200 }),
      () => clock
    )
    await expect(unsealedOAuth.beginLogin('openai-codex')).rejects.toThrow(
      MercuryCredentialProtectionError
    )

    const creds = new MercuryProviderCredentials(
      root,
      () => sealingStore(true),
      () => clock
    )
    const releaseRefresh = Promise.withResolvers<void>()
    let accountIdToDisconnect = ''
    const oauth = new MercuryOAuthManager(
      creds,
      root,
      async (url, init) => {
        if (url === 'https://auth.openai.com/api/accounts/deviceauth/usercode') {
          return new Response(JSON.stringify({ device_auth_id: 'd1', user_code: 'U1' }), {
            status: 200
          })
        }
        if (url === 'https://auth.openai.com/api/accounts/deviceauth/token') {
          return new Response(JSON.stringify({ authorization_code: 'c1', code_verifier: 'v1' }), {
            status: 200
          })
        }
        const body = new URLSearchParams(String(init?.body ?? ''))
        if (body.get('grant_type') === 'authorization_code') {
          return new Response(
            JSON.stringify({
              access_token: 'tok-initial',
              refresh_token: 'secret-refresh-token',
              expires_in: 180
            }),
            { status: 200 }
          )
        }
        oauth.disconnect('openai-codex', accountIdToDisconnect)
        await releaseRefresh.promise
        return new Response(
          JSON.stringify({
            access_token: 'tok-resurrected',
            refresh_token: 'r2',
            expires_in: 3600
          }),
          { status: 200 }
        )
      },
      () => clock,
      async () => {}
    )

    const login = await oauth.beginLogin('openai-codex')
    const account = await oauth.finishLogin(login.id)
    accountIdToDisconnect = account.id
    clock += 100 * 1000
    const pendingRefresh = oauth.resolveAvatarCredential('openai-codex', account.id)
    releaseRefresh.resolve()
    await expect(pendingRefresh).rejects.toThrow(/disconnected/i)
    expect(oauth.listAccounts('openai-codex')).toEqual([])

    await writeFile(join(root, 'mercury-accounts.json'), '{not valid json', 'utf8')
    expect(() => oauth.listAccounts('openai-codex')).toThrow(MercuryAccountsUnreadableError)
  })

  it('refreshes Qwen CLI credentials once under concurrent calls and preserves external files cleanly', async () => {
    const root = await tempRoot()
    const qwenPath = join(root, 'oauth_creds.json')
    const clock = 1_700_000_000_000
    await writeFile(
      qwenPath,
      JSON.stringify({
        access_token: 'qwen-old',
        refresh_token: 'qwen-refresh-secret',
        expiry_date: clock - 10_000
      }),
      'utf8'
    )
    let calls = 0
    const [a, b] = await Promise.all([
      resolveQwenCliToken(
        qwenPath,
        async () => {
          calls += 1
          await Promise.resolve()
          return new Response(
            JSON.stringify({
              access_token: 'qwen-new',
              refresh_token: 'qwen-refresh-2',
              expires_in: 3600
            }),
            { status: 200 }
          )
        },
        () => clock
      ),
      resolveQwenCliToken(
        qwenPath,
        async () => {
          calls += 1
          return new Response('{}', { status: 500 })
        },
        () => clock
      )
    ])
    expect(a).toBe('qwen-new')
    expect(b).toBe('qwen-new')
    expect(calls).toBe(1)

    await writeFile(
      qwenPath,
      JSON.stringify({
        access_token: 'qwen-expired',
        refresh_token: 'qwen-secret-2',
        expiry_date: 0
      }),
      'utf8'
    )
    await expect(
      resolveQwenCliToken(
        qwenPath,
        async () =>
          new Response(JSON.stringify({ error_description: 'bad token qwen-secret-2' }), {
            status: 400
          }),
        () => clock
      )
    ).rejects.toThrow('Qwen token refresh failed: bad token [redacted]')
  })
})

const CODEX_POLL_URL = 'https://auth.openai.com/api/accounts/deviceauth/token'

const DEVICE_SIGN_INS = [
  {
    provider: 'openai-codex' as const,
    pollUrl: CODEX_POLL_URL,
    replies: {
      'https://auth.openai.com/api/accounts/deviceauth/usercode': {
        device_auth_id: 'dev-codex',
        user_code: 'CODEX-1',
        interval: 5
      },
      [CODEX_POLL_URL]: { authorization_code: 'auth-code', code_verifier: 'verifier' },
      'https://auth.openai.com/oauth/token': {
        access_token: 'signed-in',
        refresh_token: 'refresh',
        expires_in: 3600
      }
    }
  },
  {
    provider: 'nous' as const,
    pollUrl: 'https://portal.nousresearch.com/api/oauth/token',
    replies: {
      'https://portal.nousresearch.com/api/oauth/device/code': {
        verification_uri: 'https://portal.nousresearch.com/device',
        user_code: 'NOUS-1',
        device_code: 'dev-nous',
        interval: 5
      },
      'https://portal.nousresearch.com/api/oauth/token': {
        access_token: 'signed-in',
        refresh_token: 'refresh',
        expires_in: 3600,
        scope: 'inference:invoke'
      }
    }
  },
  {
    provider: 'xai-oauth' as const,
    pollUrl: 'https://auth.x.ai/oauth2/token',
    replies: {
      'https://auth.x.ai/oauth2/device/code': {
        verification_uri: 'https://accounts.x.ai/device',
        user_code: 'XAI-1',
        device_code: 'dev-xai',
        interval: 5
      },
      'https://auth.x.ai/.well-known/openid-configuration': {
        token_endpoint: 'https://auth.x.ai/oauth2/token'
      },
      'https://auth.x.ai/oauth2/token': {
        access_token: 'signed-in',
        refresh_token: 'refresh',
        expires_in: 3600
      }
    }
  },
  {
    provider: 'minimax-oauth' as const,
    pollUrl: 'https://api.minimax.io/oauth/token',
    replies: {
      'https://api.minimax.io/oauth/code': {
        verification_uri: 'https://account.minimax.io/device',
        user_code: 'MM-1',
        expired_in: 600,
        interval: 5000
      },
      'https://api.minimax.io/oauth/token': {
        status: 'success',
        access_token: 'signed-in',
        refresh_token: 'refresh',
        expired_in: 3600
      }
    }
  }
]

type DeviceSignIn = {
  pollUrl: string
  replies: Record<string, Record<string, unknown> | undefined>
}

async function signInHarness(
  signIn: DeviceSignIn,
  failure: (url: string, attempt: number) => Response | Error | null
): Promise<{ oauth: MercuryOAuthManager; requests: string[]; sleeps: number[] }> {
  const root = await tempRoot()
  let clock = 1_700_000_000_000
  const requests: string[] = []
  const sleeps: number[] = []
  const now = (): number => clock
  const oauth = new MercuryOAuthManager(
    new MercuryProviderCredentials(root, () => sealingStore(true), now),
    root,
    async (url, init) => {
      requests.push(url)
      const failed = failure(url, requests.filter((seen) => seen === url).length)
      if (failed instanceof Error) {
        throw failed
      }
      if (failed) {
        return failed
      }
      const state = new URLSearchParams(String(init?.body ?? '')).get('state')
      return new Response(JSON.stringify({ ...signIn.replies[url], ...(state ? { state } : {}) }))
    },
    now,
    async (ms) => {
      sleeps.push(ms)
      clock += ms
    }
  )
  return { oauth, requests, sleeps }
}

describe('device sign-in polling through temporary failures', () => {
  it.each(DEVICE_SIGN_INS)(
    'signs in to $provider after a network error, a dropped response and a 503',
    async (signIn) => {
      const failures = [
        () => new TypeError('fetch failed'),
        () =>
          new Response(
            new ReadableStream({ pull: (stream) => stream.error(new TypeError('terminated')) })
          ),
        () => new Response('<html>Unavailable</html>', { status: 503 })
      ]
      const { oauth, sleeps } = await signInHarness(signIn, (url, attempt) =>
        url === signIn.pollUrl ? (failures[attempt - 1]?.() ?? null) : null
      )

      const login = await oauth.beginLogin(signIn.provider)
      const account = await oauth.finishLogin(login.id)

      expect(sleeps).toEqual([5000, 10_000, 15_000, 20_000])
      const credential = await oauth.resolveAvatarCredential(signIn.provider, account.id)
      expect(credential?.accessToken).toBe('signed-in')
    }
  )

  it('stops retrying when the sign-in is cancelled or the code expires', async () => {
    const [codex] = DEVICE_SIGN_INS
    let cancel = (): void => {}
    const { oauth, requests } = await signInHarness(codex, (url) => {
      if (url !== codex.pollUrl) {
        return null
      }
      cancel()
      return new TypeError('fetch failed')
    })

    const expiring = await oauth.beginLogin(codex.provider)
    await expect(oauth.finishLogin(expiring.id)).rejects.toThrow('The sign-in code expired.')

    const cancelled = await oauth.beginLogin(codex.provider)
    cancel = () => oauth.cancelLogin(cancelled.id)
    requests.length = 0
    await expect(oauth.finishLogin(cancelled.id)).rejects.toThrow('Sign-in cancelled.')
    expect(requests).toEqual([codex.pollUrl])
  })

  it('does not retry a refused response or the single-use Codex code exchange', async () => {
    const [codex] = DEVICE_SIGN_INS
    const redirected = await signInHarness(codex, (url) =>
      url === codex.pollUrl
        ? new Response(null, { status: 302, headers: { location: 'https://example.com/' } })
        : null
    )
    const redirectedLogin = await redirected.oauth.beginLogin(codex.provider)
    await expect(redirected.oauth.finishLogin(redirectedLogin.id)).rejects.toThrow(
      /unexpected redirect/
    )

    const exchangeUrl = 'https://auth.openai.com/oauth/token'
    const exchange = await signInHarness(codex, (url) =>
      url === exchangeUrl ? new Response('', { status: 503 }) : null
    )
    const exchangeLogin = await exchange.oauth.beginLogin(codex.provider)
    await expect(exchange.oauth.finishLogin(exchangeLogin.id)).rejects.toThrow(
      /token exchange failed/
    )
    expect(exchange.requests.filter((url) => url === exchangeUrl)).toHaveLength(1)
  })
})
