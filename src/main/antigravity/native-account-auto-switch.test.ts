import { describe, expect, it, vi } from 'vitest'
import { fetchAntigravityRateLimits } from '../rate-limits/antigravity-usage-fetcher'
import { credential, harness } from './native-account-test-fixtures'

const NOW = Date.parse('2026-12-01T00:00:00Z')
const RESET = new Date(NOW + 3_600_000).toISOString()
const VALID_AUTH = new Date(NOW + 3_600_000).toISOString()

function quotaReply(gemini: number, thirdParty: number) {
  return JSON.stringify({
    status: 'SUCCESS',
    num_turns: 0,
    conversation_id: '',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                window: 'weekly',
                remaining_fraction: gemini,
                reset_time: RESET
              }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                window: 'weekly',
                remaining_fraction: thirdParty,
                reset_time: RESET
              }
            ]
          }
        ]
      }
    }
  })
}

async function setup(options: { enabled?: boolean; candidateExpiry?: string } = {}) {
  let time = NOW
  const source = credential('source', 1, 'source@example.invalid', VALID_AUTH)
  const destination = credential(
    'destination',
    2,
    'destination@example.invalid',
    options.candidateExpiry ?? VALID_AUTH
  )
  const h = harness(source, () => time)
  const sourceId = (await h.service.addCurrentAccount()).activeAccountId!
  h.setNative(destination)
  const destinationId = (await h.service.addCurrentAccount()).activeAccountId!
  if (options.enabled !== false) {
    await h.service.setTerminalAutoSwitch(true)
  }
  function refresh(gemini: number, thirdParty: number, mode: 'usage' | '429' | 'plain' = 'usage') {
    return h.service.refreshUsage(() =>
      fetchAntigravityRateLimits({
        captureSwitchQuota: mode !== 'plain',
        resolveCommand: async () => '/synthetic/agy',
        resolveEnvironment: async () => ({ PATH: '/synthetic' }),
        networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:3128' },
        checkCredentialPresence: async () => 'present',
        now: () => time,
        runCommand: async ({ args }) => ({
          code: 0,
          signal: null,
          timedOut: false,
          stderr: '',
          stdout:
            args?.[0] === '--version'
              ? 'agy version 1.2.11'
              : mode === '429'
                ? 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}'
                : quotaReply(gemini, thirdParty)
        })
      })
    )
  }
  await refresh(0.5, 0.75)
  await h.service.selectAccount(sourceId)
  return {
    ...h,
    source,
    sourceId,
    destination,
    destinationId,
    refresh,
    advance: (ms: number) => {
      time += ms
    }
  }
}

describe('Antigravity terminal automatic selection', () => {
  it('switches a verified, exhausted native slot once, and only at an eligible launch', async () => {
    const h = await setup()
    await h.refresh(0, 0)
    await h.service.prepareForLaunch()
    expect(h.getNative()).toBe(h.source)
    await h.service.prepareForLaunch(true)
    expect(h.getNative()).toBe(h.destination)
    expect(h.getVault().selectedAccountId).toBe(h.destinationId)
    await h.service.prepareForLaunch(true)
    expect(h.getNative()).toBe(h.destination)
  })

  it.each([
    ['one pool still has headroom despite rounding to 100%', 0, 0.001, 'usage'],
    ['transient 429 without authoritative quota', 0, 0, '429'],
    ['display-only reading without switch provenance', 0, 0, 'plain']
  ] as const)('does not switch when %s', async (_reason, gemini, thirdParty, mode) => {
    const h = await setup()
    await h.refresh(gemini, thirdParty, mode)
    await h.service.prepareForLaunch(true)
    expect(h.getNative()).toBe(h.source)
    expect(h.getVault().selectedAccountId).toBe(h.sourceId)
  })

  it('does not reuse an earlier exhausted reading after a failed explicit refresh', async () => {
    const h = await setup()
    await h.refresh(0, 0)
    await h.refresh(0, 0, '429')
    await h.service.prepareForLaunch(true)
    expect(h.getNative()).toBe(h.source)
  })

  it.each([
    'off by default',
    'stale availability',
    'expired destination OAuth',
    'changed stored login'
  ] as const)('leaves the selected account alone with %s', async (scenario) => {
    const h = await setup({
      enabled: scenario !== 'off by default',
      candidateExpiry:
        scenario === 'expired destination OAuth' ? new Date(NOW - 1).toISOString() : undefined
    })
    if (scenario === 'stale availability') {
      h.advance(11 * 60_000)
    }
    if (scenario === 'changed stored login') {
      const vault = h.getVault()
      const account = vault.accounts.find(({ id }) => id === h.destinationId)!
      account.credentials = credential('destination', 3, 'destination@example.invalid', VALID_AUTH)
      h.store.write(vault)
    }
    await h.refresh(0, 0)
    await h.service.prepareForLaunch(true)
    expect(h.getNative()).toBe(h.source)
    expect(h.getVault().selectedAccountId).toBe(h.sourceId)
  })

  it('lets a manual re-selection supersede a pending switch before its credential write', async () => {
    const h = await setup()
    await h.refresh(0, 0)
    const pendingWrite = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(h.backend.write).mockImplementationOnce(async (contents, _expected, beforeWrite) => {
      pendingWrite.resolve()
      await release.promise
      beforeWrite?.()
      h.setNative(contents)
    })
    const launch = h.service.prepareForLaunch(true)
    await pendingWrite.promise
    const manuallySelected = h.service.selectAccount(h.sourceId)
    release.resolve()
    await Promise.all([launch, manuallySelected])
    await h.service.prepareForLaunch(true)
    expect(h.getNative()).toBe(h.source)
    expect(h.getVault().selectedAccountId).toBe(h.sourceId)
  })
})
