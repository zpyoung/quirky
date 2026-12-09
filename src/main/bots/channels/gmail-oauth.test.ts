import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { connectGmail, GmailClient, type GmailCredentials, type GmailFetch } from './gmail'

const scopes = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose'
]
const token = 'synthetic-access'
const owner = 'ada@example.com'
const credentials: GmailCredentials = {
  accountEmail: owner,
  clientId: 'fixture.apps.googleusercontent.com',
  clientSecret: 'synthetic-secret',
  refreshToken: 'synthetic-refresh'
}
const clientJson = JSON.stringify({
  installed: {
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    token_uri: 'https://not-google.example/token'
  }
})

it('uses host-only PKCE and ignores unrelated loopback returns without sharing secrets', async () => {
  const opened = Promise.withResolvers<URL>()
  let tokenForm: URLSearchParams | undefined
  const fetch: GmailFetch = async (address, request) => {
    if (address === 'https://oauth2.googleapis.com/token') {
      tokenForm = new URLSearchParams(String(request?.body))
      return Response.json({
        access_token: token,
        refresh_token: credentials.refreshToken,
        expires_in: 3600,
        scope: scopes.join(' ')
      })
    }
    if (
      address === 'https://gmail.googleapis.com/gmail/v1/users/me/profile' &&
      new Headers(request?.headers).get('authorization') === `Bearer ${token}`
    ) {
      return Response.json({ emailAddress: owner, historyId: '100' })
    }
    return new Response(null, { status: 403 })
  }
  const controller = new AbortController()
  const connecting = connectGmail(clientJson, {
    fetch,
    signal: controller.signal,
    openExternal: async (url) => {
      opened.resolve(new URL(url))
    }
  })
  try {
    const auth = await Promise.race([
      opened.promise,
      connecting.then(() => {
        throw new Error('connected before OAuth')
      })
    ])
    expect(auth.origin).toBe('https://accounts.google.com')
    expect(auth.searchParams.get('scope')?.split(' ')).toEqual(scopes)
    expect(auth.searchParams.get('access_type')).toBe('offline')
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
    expect(auth.href).not.toContain(credentials.clientSecret)
    const redirect = new URL(auth.searchParams.get('redirect_uri') ?? '')
    expect(redirect.hostname).toBe('127.0.0.1')
    redirect.searchParams.set('state', 'wrong')
    redirect.searchParams.set('code', 'wrong-code')
    const probe = await globalThis.fetch(redirect)
    await probe.text()
    expect(probe.status).toBe(404)
    expect(tokenForm).toBeUndefined()
    redirect.searchParams.set('state', auth.searchParams.get('state') ?? '')
    redirect.searchParams.set('code', 'returned-code')
    const callback = await globalThis.fetch(redirect)
    expect(await callback.text()).not.toContain('returned-code')
    await expect(connecting).resolves.toEqual({
      credentials,
      profile: { email: owner, historyId: '100' }
    })
    expect(tokenForm?.get('code')).toBe('returned-code')
    const verifier = tokenForm?.get('code_verifier') ?? ''
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      auth.searchParams.get('code_challenge')
    )
    expect(tokenForm?.get('client_secret')).toBe(credentials.clientSecret)
  } finally {
    controller.abort()
    await connecting.catch(() => {})
  }
})

it('rejects non-desktop client JSON without exposing its contents', async () => {
  let opened = false
  await expect(
    connectGmail(JSON.stringify({ web: { client_secret: credentials.clientSecret } }), {
      openExternal: async () => {
        opened = true
      }
    })
  ).rejects.toThrow('Desktop app')
  expect(opened).toBe(false)
})

it('refreshes on authorization failure and awaits sealing a rotated refresh token', async () => {
  const refreshes: (string | null)[] = []
  const sealed: GmailCredentials[] = []
  const fetch: GmailFetch = async (address, init) => {
    if (address.endsWith('/token')) {
      refreshes.push(new URLSearchParams(String(init?.body)).get('refresh_token'))
      return Response.json({
        access_token: `access-${refreshes.length}`,
        expires_in: 3600,
        refresh_token: 'rotated'
      })
    }
    if (address.endsWith('/profile')) {
      return Response.json({ emailAddress: owner, historyId: '100' })
    }
    if (new Headers(init?.headers).get('authorization') === 'Bearer access-1') {
      return new Response(null, { status: 401 })
    }
    return Response.json({ labels: [{ id: 'INBOX', name: 'INBOX' }] })
  }
  const client = new GmailClient(credentials, {
    fetch,
    onCredentialsChanged: async (updated) => {
      await Promise.resolve()
      sealed.push(updated)
    }
  })
  await expect(client.listLabels()).resolves.toEqual([{ id: 'INBOX', name: 'INBOX' }])
  expect(refreshes).toEqual([credentials.refreshToken, 'rotated'])
  expect(sealed).toEqual([{ ...credentials, refreshToken: 'rotated' }])
})

it('will not use a refreshed grant for a different mailbox', async () => {
  let mailboxRead = false
  const client = new GmailClient(credentials, {
    fetch: async (url) => {
      if (url.endsWith('/token')) {
        return Response.json({ access_token: token, expires_in: 3600 })
      }
      if (url.endsWith('/profile')) {
        return Response.json({ emailAddress: 'different@example.com', historyId: '100' })
      }
      mailboxRead = true
      return Response.json({ labels: [] })
    }
  })
  await expect(client.listLabels()).rejects.toThrow('no longer match the connected account')
  expect(mailboxRead).toBe(false)
})
