import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SecretStore } from '../../shared/secret-store'
import { MercuryAccounts } from './mercury-accounts'
import { MercuryProviderCredentials } from './mercury-provider-credentials'

function sealingStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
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
  const dir = await mkdtemp(join(tmpdir(), 'mercury-accounts-'))
  roots.push(dir)
  return dir
}

describe('MercuryAccounts host reuse, discovery, and authorization', () => {
  it('reuses existing host sources for Codex, Grok CLI, Qwen CLI, and Hermes CLI without touching them on disconnect', async () => {
    const dir = await tempRoot()
    const mercuryRoot = join(dir, 'mercury')
    const codexManagedHome = join(dir, 'codex-accounts', 'acct-uuid-1', 'home')
    const codexCliHome = join(dir, 'system-codex')
    const qwenPath = join(dir, 'qwen', 'oauth_creds.json')
    const hermesPath = join(dir, 'hermes', 'auth.json')
    await mkdir(codexManagedHome, { recursive: true })
    await mkdir(codexCliHome, { recursive: true })
    await mkdir(join(dir, 'qwen'), { recursive: true })
    await mkdir(join(dir, 'hermes'), { recursive: true })

    const jwtPayload = Buffer.from(
      JSON.stringify({
        email: 'codex@example.com',
        'https://api.openai.com/auth': {
          chatgpt_plan_type: 'pro',
          chatgpt_account_id: 'org_pro_1'
        }
      })
    ).toString('base64url')
    const managedToken = `h.${jwtPayload}.s`
    await writeFile(
      join(codexManagedHome, 'auth.json'),
      JSON.stringify({
        tokens: { access_token: managedToken, id_token: managedToken }
      }),
      'utf8'
    )
    await writeFile(
      join(codexCliHome, 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: 'sk-should-be-ignored-for-oauth' }),
      'utf8'
    )
    await writeFile(
      qwenPath,
      JSON.stringify({
        access_token: 'qwen-cli-tok',
        refresh_token: 'qwen-cli-ref',
        expiry_date: 2_000_000_000_000
      }),
      'utf8'
    )
    await writeFile(
      hermesPath,
      JSON.stringify({
        providers: {
          nous: {
            access_token: 'hermes-nous-tok',
            portal_base_url: 'https://portal.nousresearch.com',
            inference_base_url: 'https://inference-api.nousresearch.com/v1',
            scope: 'inference:invoke',
            expires_at: 2_000_000_000
          }
        }
      }),
      'utf8'
    )

    const creds = new MercuryProviderCredentials(mercuryRoot, sealingStore)
    const accounts = new MercuryAccounts(creds, mercuryRoot, {
      now: () => 1_700_000_000_000,
      codexManagedHomes: () => [codexManagedHome],
      systemCodexHome: () => codexCliHome,
      qwenCredsPath: () => qwenPath,
      hermesAuthPath: () => hermesPath,
      readGrokAuth: () => ({
        status: 'ok',
        session: {
          accessToken: 'grok-cli-tok',
          userId: 'u1',
          email: 'grok@x.ai',
          teamId: null,
          expiresAtMs: 2_000_000_000_000,
          oidcClientId: null
        }
      })
    })

    expect(await accounts.accounts('openai-codex')).toEqual([
      { id: 'codex-managed:acct-uuid-1', label: 'codex@example.com (Personal (Pro))' }
    ])
    expect(await accounts.accounts('qwen-oauth')).toEqual([
      { id: 'qwen-cli:default', label: 'Qwen CLI' }
    ])
    expect(await accounts.accounts('xai-oauth')).toEqual([
      { id: 'grok-cli:default', label: 'grok@x.ai (Grok CLI)' }
    ])
    expect(await accounts.accounts('nous')).toEqual([
      { id: 'hermes-cli:nous', label: 'Hermes CLI' }
    ])

    const codexAuth = await accounts.authorize(
      {
        provider: 'openai-codex',
        accountId: 'codex-managed:acct-uuid-1',
        model: 'gpt-5.5',
        protocol: 'responses',
        billing: { kind: 'flat' }
      },
      'caller-supplied-key-must-be-ignored'
    )
    expect(codexAuth.url.toString()).toBe('https://chatgpt.com/backend-api/codex/responses')
    expect(codexAuth.headers.authorization).toBe(`Bearer ${managedToken}`)
    expect(codexAuth.headers['ChatGPT-Account-ID']).toBe('org_pro_1')

    const xaiAuth = await accounts.authorize(
      {
        provider: 'xai-oauth',
        accountId: 'grok-cli:default',
        model: 'grok-4',
        protocol: 'chat',
        billing: { kind: 'flat' }
      },
      null
    )
    expect(xaiAuth.url.toString()).toBe('https://api.x.ai/v1/chat/completions')
    expect(xaiAuth.headers.authorization).toBe('Bearer grok-cli-tok')

    await accounts.disconnect('qwen-oauth', 'qwen-cli:default')
    await accounts.disconnect('openai-codex', 'codex-managed:acct-uuid-1')
    expect(JSON.parse(await readFile(qwenPath, 'utf8')).access_token).toBe('qwen-cli-tok')
    expect(
      JSON.parse(await readFile(join(codexManagedHome, 'auth.json'), 'utf8')).tokens.access_token
    ).toBe(managedToken)
  })

  it('uses discovered trusted OpenCode Go URLs, preserves Command Code ZDR, and accepts unlisted exact model IDs', async () => {
    const dir = await tempRoot()
    const mercuryRoot = join(dir, 'mercury')
    const creds = new MercuryProviderCredentials(mercuryRoot, sealingStore)
    const accounts = new MercuryAccounts(creds, mercuryRoot, {
      now: () => 1_700_000_000_000,
      env: {},
      fetch: async (url) => {
        if (url === 'https://opencode.ai/inference/go/v1/models') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'claude-sonnet-4',
                  recommended_api: 'messages',
                  api: {
                    messages: {
                      base_url: 'https://opencode.ai/inference/go/custom-anthropic/v1'
                    }
                  }
                }
              ]
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
    })

    const discovered = await accounts.models({ provider: 'opencode_go' }, 'go-api-key')
    expect(discovered).toEqual([{ id: 'claude-sonnet-4', protocol: 'messages' }])

    const discoveredAuth = await accounts.authorize(
      {
        provider: 'opencode_go',
        model: 'claude-sonnet-4',
        protocol: 'messages',
        billing: { kind: 'flat' }
      },
      'go-api-key'
    )
    expect(discoveredAuth.url.toString()).toBe(
      'https://opencode.ai/inference/go/custom-anthropic/v1/messages'
    )

    const unlistedAuth = await accounts.authorize(
      {
        provider: 'opencode_go',
        model: 'unlisted-exact-model',
        protocol: 'responses',
        billing: { kind: 'flat' }
      },
      'go-api-key'
    )
    expect(unlistedAuth.url.toString()).toBe('https://opencode.ai/inference/go/openai/v1/responses')

    const cmdAuth = await accounts.authorize(
      {
        provider: 'commandcode',
        model: 'claude-sonnet-5-5',
        protocol: 'messages',
        billing: { kind: 'token' }
      },
      'cmd-api-key'
    )
    expect(cmdAuth.url.toString()).toBe('https://api.commandcode.ai/provider/v1/messages')
    expect(cmdAuth.headers['x-cmd-zdr']).toBe('1')
    expect(cmdAuth.headers.authorization).toBe('Bearer cmd-api-key')
    expect(cmdAuth.headers['x-api-key']).toBeUndefined()
  })

  it('authorizes Avatar-owned OAuth logins and revokes only Avatar storage on disconnect', async () => {
    const dir = await tempRoot()
    const mercuryRoot = join(dir, 'mercury')
    const creds = new MercuryProviderCredentials(mercuryRoot, sealingStore)
    const accounts = new MercuryAccounts(creds, mercuryRoot, {
      now: () => 1_700_000_000_000,
      sleep: async () => {},
      codexManagedHomes: () => [],
      systemCodexHome: () => null,
      qwenCredsPath: () => null,
      hermesAuthPath: () => null,
      readGrokAuth: () => ({ status: 'missing' }),
      fetch: async (url) => {
        if (url === 'https://portal.nousresearch.com/api/oauth/device/code') {
          return new Response(
            JSON.stringify({
              verification_uri: 'https://portal.nousresearch.com/device',
              user_code: 'N-123',
              device_code: 'd-nous'
            }),
            { status: 200 }
          )
        }
        if (url === 'https://portal.nousresearch.com/api/oauth/token') {
          return new Response(
            JSON.stringify({
              access_token: 'avatar-nous-tok',
              refresh_token: 'avatar-nous-ref',
              expires_in: 3600,
              scope: 'inference:invoke',
              inference_base_url: 'https://inference-api.nousresearch.com/v1'
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            data: [{ id: 'hermes-4', pricing: { prompt: '0.000001', completion: '0.000002' } }]
          }),
          { status: 200 }
        )
      }
    })

    const login = await accounts.beginLogin('nous')
    const saved = await accounts.finishLogin(login.id)
    expect(await accounts.accounts('nous')).toEqual([saved])

    const models = await accounts.models({ provider: 'nous', accountId: saved.id }, null)
    expect(models).toEqual([
      {
        id: 'hermes-4',
        protocol: 'chat',
        rates: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }
      }
    ])

    const auth = await accounts.authorize(
      {
        provider: 'nous',
        accountId: saved.id,
        model: 'hermes-4',
        protocol: 'chat',
        billing: { kind: 'token' }
      },
      null
    )
    expect(auth.url.toString()).toBe('https://inference-api.nousresearch.com/v1/chat/completions')
    expect(auth.headers.authorization).toBe('Bearer avatar-nous-tok')

    await accounts.disconnect('nous', saved.id)
    expect(await accounts.accounts('nous')).toEqual([])
    await expect(
      accounts.authorize(
        {
          provider: 'nous',
          accountId: saved.id,
          model: 'hermes-4',
          protocol: 'chat',
          billing: { kind: 'token' }
        },
        null
      )
    ).rejects.toThrow(/Sign in to Nous Portal first/i)
  })
})
