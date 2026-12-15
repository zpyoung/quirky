import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MercuryConnection } from '../../shared/mercury-connections'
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

    const codexList = await accounts.accounts('openai-codex')
    expect(codexList).toEqual([
      {
        id: expect.stringMatching(/^codex-managed:acct-uuid-1:[0-9a-f]{32}$/),
        label: 'codex@example.com (Personal (Pro))'
      }
    ])
    const qwenList = await accounts.accounts('qwen-oauth')
    expect(qwenList).toEqual([
      { id: expect.stringMatching(/^qwen-cli:[0-9a-f]{32}$/), label: 'Qwen CLI' }
    ])
    const xaiList = await accounts.accounts('xai-oauth')
    expect(xaiList).toEqual([
      {
        id: expect.stringMatching(/^grok-cli:[0-9a-f]{32}$/),
        label: 'grok@x.ai (Grok CLI)'
      }
    ])
    const nousList = await accounts.accounts('nous')
    expect(nousList).toEqual([
      { id: expect.stringMatching(/^hermes-cli:nous:[0-9a-f]{32}$/), label: 'Hermes CLI' }
    ])

    const codexRef = codexList[0].id
    const qwenRef = qwenList[0].id
    const xaiRef = xaiList[0].id
    const nousRef = nousList[0].id

    const codexAuth = await accounts.authorize(
      {
        provider: 'openai-codex',
        accountId: codexRef,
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
        accountId: xaiRef,
        model: 'grok-4',
        protocol: 'chat',
        billing: { kind: 'flat' }
      },
      null
    )
    expect(xaiAuth.url.toString()).toBe('https://api.x.ai/v1/chat/completions')
    expect(xaiAuth.headers.authorization).toBe('Bearer grok-cli-tok')

    const nousAuth = await accounts.authorize(
      {
        provider: 'nous',
        accountId: nousRef,
        model: 'hermes-4',
        protocol: 'chat',
        billing: { kind: 'token' }
      },
      null
    )
    expect(nousAuth.url.toString()).toBe(
      'https://inference-api.nousresearch.com/v1/chat/completions'
    )
    expect(nousAuth.headers.authorization).toBe('Bearer hermes-nous-tok')

    await expect(
      accounts.authorize(
        {
          provider: 'openai-codex',
          accountId: 'codex-managed:acct-uuid-1',
          model: 'gpt-5.5',
          protocol: 'responses',
          billing: { kind: 'flat' }
        },
        null
      )
    ).rejects.toThrow(/binding is invalid|outdated/i)
    await expect(
      accounts.authorize(
        {
          provider: 'openai-codex',
          accountId: 'codex-cli:default',
          model: 'gpt-5.5',
          protocol: 'responses',
          billing: { kind: 'flat' }
        },
        null
      )
    ).rejects.toThrow(/binding is invalid|outdated/i)
    await expect(
      accounts.authorize(
        {
          provider: 'qwen-oauth',
          accountId: 'qwen-cli:default',
          model: 'qwen3-coder-plus',
          protocol: 'chat',
          billing: { kind: 'flat' }
        },
        null
      )
    ).rejects.toThrow(/binding is invalid|outdated/i)
    await expect(
      accounts.authorize(
        {
          provider: 'xai-oauth',
          accountId: 'grok-cli:default',
          model: 'grok-4',
          protocol: 'chat',
          billing: { kind: 'flat' }
        },
        null
      )
    ).rejects.toThrow(/binding is invalid|outdated/i)
    await expect(
      accounts.authorize(
        {
          provider: 'nous',
          accountId: 'hermes-cli:nous',
          model: 'hermes-4',
          protocol: 'chat',
          billing: { kind: 'token' }
        },
        null
      )
    ).rejects.toThrow(/binding is invalid|outdated/i)

    await accounts.disconnect('qwen-oauth', qwenRef)
    await accounts.disconnect('openai-codex', codexRef)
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

  it('binds Codex, Grok, Qwen, and Hermes host credentials to account identity and fails closed when replaced', async () => {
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

    const makeJwt = (payload: Record<string, unknown>) =>
      `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`

    const managedIdJwt = makeJwt({
      email: 'alice@example.com',
      sub: 'user-alice',
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_alice' }
    })
    const cliIdJwt = makeJwt({
      email: 'cli@example.com',
      sub: 'user-cli',
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_cli' }
    })
    const managedAccess1 = makeJwt({
      sub: 'user-alice',
      exp: 2_000_000_000,
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_alice' }
    })
    const cliAccess1 = makeJwt({
      sub: 'user-cli',
      exp: 2_000_000_000,
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_cli' }
    })

    await writeFile(
      join(codexManagedHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: managedAccess1, id_token: managedIdJwt } }),
      'utf8'
    )
    await writeFile(
      join(codexCliHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: cliAccess1, id_token: cliIdJwt } }),
      'utf8'
    )
    await writeFile(
      qwenPath,
      JSON.stringify({
        access_token: 'qwen-expired-1',
        refresh_token: 'qwen-ref-1',
        expiry_date: 1_699_000_000_000
      }),
      'utf8'
    )
    await writeFile(
      hermesPath,
      JSON.stringify({
        providers: {
          nous: {
            access_token: 'hermes-nous-tok-1',
            refresh_token: 'hermes-nous-ref-1',
            portal_base_url: 'https://portal.nousresearch.com',
            inference_base_url: 'https://inference-api.nousresearch.com/v1',
            scope: 'inference:invoke',
            expires_at: 2_000_000_000
          }
        }
      }),
      'utf8'
    )

    let grokSession = {
      accessToken: 'grok-tok-1',
      userId: 'grok-u1',
      email: 'grok1@x.ai',
      teamId: 'team-1',
      expiresAtMs: 2_000_000_000_000,
      oidcClientId: null
    }
    let qwenRefreshCalls = 0
    const creds = new MercuryProviderCredentials(mercuryRoot, sealingStore)
    const deps = {
      now: () => 1_700_000_000_000,
      codexManagedHomes: () => [codexManagedHome],
      systemCodexHome: () => codexCliHome,
      qwenCredsPath: () => qwenPath,
      hermesAuthPath: () => hermesPath,
      readGrokAuth: () => ({ status: 'ok' as const, session: grokSession }),
      fetch: async (url: string) => {
        if (url === 'https://chat.qwen.ai/api/v1/oauth2/token') {
          qwenRefreshCalls += 1
          return new Response(
            JSON.stringify({
              access_token: 'qwen-tok-2',
              refresh_token: 'qwen-ref-2',
              expires_in: 3600
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
    }
    const accounts = new MercuryAccounts(creds, mercuryRoot, deps)

    const initialCodex = await accounts.accounts('openai-codex')
    const managedRef = initialCodex.find((a) => a.id.startsWith('codex-managed:'))?.id ?? ''
    const cliRef = initialCodex.find((a) => a.id.startsWith('codex-cli:'))?.id ?? ''
    const grokRef = (await accounts.accounts('xai-oauth'))[0].id
    const qwenRef = (await accounts.accounts('qwen-oauth'))[0].id
    const hermesRef = (await accounts.accounts('nous'))[0].id
    expect(managedRef).toMatch(/^codex-managed:acct-uuid-1:[0-9a-f]{32}$/)
    expect(cliRef).toMatch(/^codex-cli:[0-9a-f]{32}$/)
    expect(grokRef).toMatch(/^grok-cli:[0-9a-f]{32}$/)
    expect(qwenRef).toMatch(/^qwen-cli:[0-9a-f]{32}$/)
    expect(hermesRef).toMatch(/^hermes-cli:nous:[0-9a-f]{32}$/)

    // Same-account token refreshes succeed under the saved references
    const managedAccess2 = makeJwt({
      sub: 'user-alice',
      exp: 2_100_000_000,
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_alice' }
    })
    const cliAccess2 = makeJwt({
      sub: 'user-cli',
      exp: 2_100_000_000,
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_cli' }
    })
    await writeFile(
      join(codexManagedHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: managedAccess2, id_token: managedIdJwt } }),
      'utf8'
    )
    await writeFile(
      join(codexCliHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: cliAccess2, id_token: cliIdJwt } }),
      'utf8'
    )
    grokSession = { ...grokSession, accessToken: 'grok-tok-2' }
    await writeFile(
      hermesPath,
      JSON.stringify({
        providers: {
          nous: {
            access_token: 'hermes-nous-tok-2',
            refresh_token: 'hermes-nous-ref-1',
            portal_base_url: 'https://portal.nousresearch.com',
            inference_base_url: 'https://inference-api.nousresearch.com/v1',
            scope: 'inference:invoke',
            expires_at: 2_100_000_000
          }
        }
      }),
      'utf8'
    )

    expect(
      (
        await accounts.authorize(
          {
            provider: 'openai-codex',
            accountId: managedRef,
            model: 'gpt-5.5',
            protocol: 'responses',
            billing: { kind: 'flat' }
          },
          null
        )
      ).headers.authorization
    ).toBe(`Bearer ${managedAccess2}`)
    expect(
      (
        await accounts.authorize(
          {
            provider: 'openai-codex',
            accountId: cliRef,
            model: 'gpt-5.5',
            protocol: 'responses',
            billing: { kind: 'flat' }
          },
          null
        )
      ).headers.authorization
    ).toBe(`Bearer ${cliAccess2}`)
    expect(
      (
        await accounts.authorize(
          {
            provider: 'xai-oauth',
            accountId: grokRef,
            model: 'grok-4',
            protocol: 'chat',
            billing: { kind: 'flat' }
          },
          null
        )
      ).headers.authorization
    ).toBe('Bearer grok-tok-2')
    expect(
      (
        await accounts.authorize(
          {
            provider: 'nous',
            accountId: hermesRef,
            model: 'hermes-4',
            protocol: 'chat',
            billing: { kind: 'token' }
          },
          null
        )
      ).headers.authorization
    ).toBe('Bearer hermes-nous-tok-2')

    // Qwen refresh rotates refresh_token under Quirky's binding and preserves the saved identity across restarts
    expect(
      (
        await accounts.authorize(
          {
            provider: 'qwen-oauth',
            accountId: qwenRef,
            model: 'qwen3-coder-plus',
            protocol: 'chat',
            billing: { kind: 'flat' }
          },
          null
        )
      ).headers.authorization
    ).toBe('Bearer qwen-tok-2')
    expect(qwenRefreshCalls).toBe(1)
    const restarted = new MercuryAccounts(creds, mercuryRoot, deps)
    expect(await restarted.accounts('qwen-oauth')).toEqual([{ id: qwenRef, label: 'Qwen CLI' }])
    expect(
      (
        await restarted.authorize(
          {
            provider: 'qwen-oauth',
            accountId: qwenRef,
            model: 'qwen3-coder-plus',
            protocol: 'chat',
            billing: { kind: 'flat' }
          },
          null
        )
      ).headers.authorization
    ).toBe('Bearer qwen-tok-2')

    // Replacing credentials at the same paths with different accounts fails closed on authorize and models
    const bobJwt = makeJwt({
      email: 'bob@example.com',
      sub: 'user-bob',
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_bob' }
    })
    const cliOtherWorkspaceJwt = makeJwt({
      email: 'cli@example.com',
      sub: 'user-cli',
      'https://api.openai.com/auth': { chatgpt_account_id: 'org_cli_team_2' }
    })
    await writeFile(
      join(codexManagedHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: bobJwt, id_token: bobJwt } }),
      'utf8'
    )
    await writeFile(
      join(codexCliHome, 'auth.json'),
      JSON.stringify({
        tokens: { access_token: cliOtherWorkspaceJwt, id_token: cliOtherWorkspaceJwt }
      }),
      'utf8'
    )
    grokSession = {
      accessToken: 'grok-tok-other',
      userId: 'grok-u2',
      email: 'other@x.ai',
      teamId: 'team-1',
      expiresAtMs: 2_000_000_000_000,
      oidcClientId: null
    }
    await writeFile(
      qwenPath,
      JSON.stringify({
        access_token: 'qwen-tok-other',
        refresh_token: 'qwen-ref-other',
        expiry_date: 2_000_000_000_000
      }),
      'utf8'
    )
    await writeFile(
      hermesPath,
      JSON.stringify({
        providers: {
          nous: {
            access_token: 'hermes-nous-tok-other',
            refresh_token: 'hermes-nous-ref-other',
            portal_base_url: 'https://portal.nousresearch.com',
            inference_base_url: 'https://inference-api.nousresearch.com/v1',
            scope: 'inference:invoke',
            expires_at: 2_000_000_000
          }
        }
      }),
      'utf8'
    )

    const replacedConnections: MercuryConnection[] = [
      {
        provider: 'openai-codex',
        accountId: managedRef,
        model: 'gpt-5.5',
        protocol: 'responses',
        billing: { kind: 'flat' }
      },
      {
        provider: 'openai-codex',
        accountId: cliRef,
        model: 'gpt-5.5',
        protocol: 'responses',
        billing: { kind: 'flat' }
      },
      {
        provider: 'xai-oauth',
        accountId: grokRef,
        model: 'grok-4',
        protocol: 'chat',
        billing: { kind: 'flat' }
      },
      {
        provider: 'qwen-oauth',
        accountId: qwenRef,
        model: 'qwen3-coder-plus',
        protocol: 'chat',
        billing: { kind: 'flat' }
      },
      {
        provider: 'nous',
        accountId: hermesRef,
        model: 'hermes-4',
        protocol: 'chat',
        billing: { kind: 'token' }
      }
    ]
    for (const connection of replacedConnections) {
      await expect(
        restarted.models({ provider: connection.provider, accountId: connection.accountId }, null)
      ).rejects.toThrow(/changed/i)
      await expect(restarted.authorize(connection, null)).rejects.toThrow(/changed/i)
    }

    const updatedCodex = await restarted.accounts('openai-codex')
    expect(updatedCodex.find((a) => a.id.startsWith('codex-managed:'))?.id).not.toBe(managedRef)
    expect(updatedCodex.find((a) => a.id.startsWith('codex-cli:'))?.id).not.toBe(cliRef)
    expect((await restarted.accounts('xai-oauth'))[0].id).not.toBe(grokRef)
    expect((await restarted.accounts('qwen-oauth'))[0].id).not.toBe(qwenRef)
    expect((await restarted.accounts('nous'))[0].id).not.toBe(hermesRef)

    // Mid-refresh replacement of Qwen credentials fails closed without overwriting the new account's file
    await writeFile(
      qwenPath,
      JSON.stringify({
        access_token: 'qwen-mid-expired',
        refresh_token: 'qwen-mid-ref-1',
        expiry_date: 1_699_000_000_000
      }),
      'utf8'
    )
    const midAccounts = new MercuryAccounts(creds, mercuryRoot, {
      ...deps,
      fetch: async (url) => {
        if (url === 'https://chat.qwen.ai/api/v1/oauth2/token') {
          await writeFile(
            qwenPath,
            JSON.stringify({
              access_token: 'qwen-swapped-tok',
              refresh_token: 'qwen-swapped-ref',
              expiry_date: 2_000_000_000_000
            }),
            'utf8'
          )
          return new Response(
            JSON.stringify({
              access_token: 'qwen-stale-refresh-tok',
              refresh_token: 'qwen-mid-ref-2',
              expires_in: 3600
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
    })
    const midRef = (await midAccounts.accounts('qwen-oauth'))[0].id
    await expect(
      midAccounts.authorize(
        {
          provider: 'qwen-oauth',
          accountId: midRef,
          model: 'qwen3-coder-plus',
          protocol: 'chat',
          billing: { kind: 'flat' }
        },
        null
      )
    ).rejects.toThrow(/changed/i)
    expect(JSON.parse(await readFile(qwenPath, 'utf8')).refresh_token).toBe('qwen-swapped-ref')
  })
})
