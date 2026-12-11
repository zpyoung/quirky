import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { addMcpServers, openMcpServerForLaunch, readMcpHostList } from './mcp-host-list'
import { finishMcpOAuthSignIn, signOutMcpOAuth, startMcpOAuthSignIn } from './mcp-oauth-sign-in'

let root: string | undefined
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => root })
}))
vi.mock('../../shared/secret-store', () => ({
  hasSecretStore: () => true,
  getSecretStore: () => ({
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from([...text].toReversed().join('')),
    decryptString: (bytes: Buffer) => [...bytes.toString()].toReversed().join('')
  })
}))

afterEach(async () => {
  setMainHttpClient(null)
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

it('binds the callback to the attempt, seals the grant, and refreshes it for allowed launches', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mcp-oauth-fixture-'))
  const origin = 'https://mcp.example.test'
  const issued: Record<string, string>[] = []
  setMainHttpClient({
    proxySession: () => null,
    async fetch(raw, init) {
      const url = new URL(raw)
      expect(url.origin).toBe(origin)
      if (url.pathname === '/mcp') {
        return new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`
          }
        })
      }
      if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] })
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          registration_endpoint: `${origin}/register`,
          token_endpoint: `${origin}/token`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none']
        })
      }
      if (url.pathname === '/register') {
        const details: unknown = JSON.parse(String(init?.body))
        return Response.json({ ...Object(details), client_id: 'fixture-client' })
      }
      if (url.pathname === '/token') {
        const params = Object.fromEntries(new URLSearchParams(String(init?.body)))
        issued.push(params)
        return params.grant_type === 'refresh_token'
          ? Response.json({
              token_type: 'Bearer',
              access_token: 'refreshed-test-value',
              expires_in: 3600
            })
          : Response.json({
              token_type: 'Bearer',
              access_token: 'initial-test-value',
              refresh_token: 'fixture-refresh-value',
              expires_in: 0
            })
      }
      return new Response(null, { status: 404 })
    }
  })
  const [server] = await addMcpServers([{ name: 'planner', url: `${origin}/mcp` }], {
    nameGiven: true
  })
  if (!server) {
    throw new Error('Could not seed the MCP fixture')
  }
  const attempt = await startMcpOAuthSignIn('test-owner', server.id, undefined, () => undefined)
  try {
    const authorization = new URL(attempt.authorizationUrl)
    const callback = new URL(authorization.searchParams.get('redirect_uri') ?? '')
    callback.searchParams.set('code', 'fixture-authorization')
    callback.searchParams.set('state', authorization.searchParams.get('state') ?? '')
    await expect(
      finishMcpOAuthSignIn('other-owner', attempt.attemptId, callback.href)
    ).rejects.toThrow('no longer active')
    await expect(
      finishMcpOAuthSignIn('test-owner', attempt.attemptId, callback.href)
    ).resolves.toBe('signed-in')
    expect(issued[0]?.code_verifier).toEqual(expect.any(String))
    const list = await readMcpHostList()
    expect(list.servers).toMatchObject([{ name: 'planner', oauthSignedIn: true }])
    const stored = await readFile(join(root, 'mcp-servers', 'servers.json'), 'utf8')
    expect(stored.includes('fixture-refresh-value')).toBe(false)
    await expect(openMcpServerForLaunch(server.id, 'claude', null)).resolves.toMatchObject({
      kind: 'on',
      config: { headers: { Authorization: 'Bearer refreshed-test-value' } }
    })
    expect(issued[1]).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'fixture-refresh-value'
    })
  } finally {
    await signOutMcpOAuth(server.id)
  }
  await expect(openMcpServerForLaunch(server.id, 'claude', null)).resolves.toMatchObject({
    kind: 'on',
    config: { headers: {} }
  })
})
