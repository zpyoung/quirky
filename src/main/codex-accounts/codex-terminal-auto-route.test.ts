import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/constants'
import type { CodexManagedAccount } from '../../shared/managed-account-types'
import { isTerminalAutoSwitchEnabled } from '../antigravity/native-account-host'
import { setMainHttpClient } from '../network/http-client'
import { resolveCodexTerminalAutoRoute } from './codex-terminal-auto-route'

const fixture = vi.hoisted(() => ({ root: '' }))
vi.mock('../../shared/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ getPath: () => fixture.root })
}))
vi.mock('../antigravity/native-account-host', () => ({ isTerminalAutoSwitchEnabled: vi.fn() }))

function savedAccount(id: string, displayOrder: number): CodexManagedAccount {
  const managedHomePath = join(fixture.root, 'codex-accounts', id, 'home')
  mkdirSync(managedHomePath, { recursive: true })
  writeFileSync(join(managedHomePath, '.quirky-managed-home'), `${id}\n`)
  const email = `${id}@example.invalid`
  writeFileSync(
    join(managedHomePath, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        account_id: `provider-${id}`,
        access_token: `synthetic-${id}`,
        refresh_token: `refresh-${id}`,
        id_token: `header.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.signature`
      }
    }),
    { mode: 0o600 }
  )
  return {
    id,
    displayOrder,
    email,
    managedHomePath,
    providerAccountId: `provider-${id}`,
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

function quota(
  exhausted: boolean,
  options?: { resetAt?: number; reason?: string; flagsKnown?: boolean }
) {
  return Response.json({
    plan_type: 'plus',
    rate_limit: {
      ...(options?.flagsKnown !== false ? { allowed: !exhausted, limit_reached: exhausted } : {}),
      primary_window: {
        used_percent: exhausted ? 100 : 15,
        reset_at: options?.resetAt ?? Math.floor(Date.now() / 1000) + 1800
      }
    },
    rate_limit_reached_type: exhausted ? { type: options?.reason ?? 'rate_limit_reached' } : null
  })
}

function setup() {
  const first = savedAccount('first', 1)
  const second = savedAccount('second', 2)
  const active = savedAccount('active', 0)
  let settings = {
    ...getDefaultSettings(fixture.root),
    activeCodexManagedAccountId: active.id,
    activeCodexManagedAccountIdsByRuntime: { host: active.id, wsl: {} },
    codexManagedAccounts: [active, second, first]
  }
  const cwd = join(fixture.root, 'project')
  mkdirSync(cwd)
  const getSettings = () => settings
  const resolveRoute = (overrides?: Partial<Parameters<typeof resolveCodexTerminalAutoRoute>[0]>) =>
    resolveCodexTerminalAutoRoute({
      command: 'codex',
      cwd,
      selectedHome: active.managedHomePath,
      getSettings,
      ...overrides
    })
  return {
    first,
    second,
    active,
    resolveRoute,
    getSettings,
    changeSelection: (id: string) => {
      settings = {
        ...settings,
        activeCodexManagedAccountId: id,
        activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
    }
  }
}

beforeEach(() => {
  fixture.root = mkdtempSync(join(tmpdir(), 'quirky-codex-terminal-'))
  for (const name of [
    'CODEX_HOME',
    'QUIRKY_CODEX_HOME',
    'CODEX_API_KEY',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'CODEX_PROFILE'
  ]) {
    vi.stubEnv(name, undefined)
  }
  vi.stubEnv('HOME', fixture.root)
  vi.mocked(isTerminalAutoSwitchEnabled).mockReturnValue(true)
})

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
  rmSync(fixture.root, { recursive: true, force: true })
})

describe('Codex terminal automatic routing', () => {
  it('reads only the usage endpoint and pins the first verified candidate without changing host selection', async () => {
    const h = setup()
    const request = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const bearer = new Headers(init?.headers).get('authorization')
      return quota(bearer === 'Bearer synthetic-active')
    })
    setMainHttpClient({ fetch: request, proxySession: () => null })
    await expect(h.resolveRoute()).resolves.toEqual({
      homePath: h.first.managedHomePath,
      fromAccountId: h.active.id
    })
    expect(h.getSettings().activeCodexManagedAccountId).toBe(h.active.id)
    expect(
      request.mock.calls.map(([url, init]) => [
        url,
        init?.method,
        new Headers(init?.headers).get('chatgpt-account-id')
      ])
    ).toEqual([
      ['https://chatgpt.com/backend-api/wham/usage', undefined, 'provider-active'],
      ['https://chatgpt.com/backend-api/wham/usage', undefined, 'provider-first']
    ])
  })

  it.each(['rounded', '429', 'past reset', 'credits'] as const)(
    'keeps the selected account for %s',
    async (scenario) => {
      const h = setup()
      const response =
        scenario === '429'
          ? new Response(null, { status: 429 })
          : quota(true, {
              flagsKnown: scenario !== 'rounded',
              resetAt: scenario === 'past reset' ? 1 : undefined,
              reason: scenario === 'credits' ? 'workspace_member_credits_depleted' : undefined
            })
      const request = vi.fn<typeof fetch>().mockResolvedValue(response)
      setMainHttpClient({ fetch: request, proxySession: () => null })
      await expect(h.resolveRoute()).resolves.toBeNull()
      expect(request).toHaveBeenCalledTimes(1)
    }
  )

  it('skips a signed-out candidate and a candidate whose home still has another login', async () => {
    const h = setup()
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(quota(true))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    setMainHttpClient({ fetch: request, proxySession: () => null })
    writeFileSync(
      join(h.second.managedHomePath, 'auth.json'),
      readFileSync(join(h.first.managedHomePath, 'auth.json')),
      { mode: 0o600 }
    )
    await expect(h.resolveRoute()).resolves.toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('rejects a verified destination when a manual choice intervenes during the read', async () => {
    const h = setup()
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(quota(true))
      .mockImplementationOnce(async () => {
        h.changeSelection(h.second.id)
        return quota(false)
      })
    setMainHttpClient({ fetch: request, proxySession: () => null })
    await expect(h.resolveRoute()).resolves.toBeNull()
    expect(h.getSettings().activeCodexManagedAccountId).toBe(h.second.id)
  })

  it('does not inspect provider quota for resumes, foreign homes, or opt-out', async () => {
    const h = setup()
    const request = vi.fn<typeof fetch>()
    setMainHttpClient({ fetch: request, proxySession: () => null })
    await expect(h.resolveRoute({ command: 'codex resume session-id' })).resolves.toBeNull()
    await expect(
      h.resolveRoute({ launchEnv: { CODEX_HOME: '/explicit/home' } })
    ).resolves.toBeNull()
    vi.mocked(isTerminalAutoSwitchEnabled).mockReturnValue(false)
    await expect(h.resolveRoute()).resolves.toBeNull()
    expect(request).not.toHaveBeenCalled()
  })
})
