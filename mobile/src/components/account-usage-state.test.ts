import { describe, expect, it } from 'vitest'

import { getHomeUsageProviders } from '../home/home-usage-providers'
import {
  decodeAccountsSnapshot,
  getInactiveProviderUsage,
  getUsageBarState,
  getWindowResetLabel,
  hasActiveProviderUsage,
  hasRenderableUsage,
  type AccountsSnapshot,
  type InactiveAccountUsage,
  type ProviderRateLimits
} from './account-usage-state'

function makeLimits(overrides: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: 0,
    error: null,
    status: 'idle',
    ...overrides
  }
}

function makeSnapshot(
  overrides: {
    claudeLimits?: ProviderRateLimits | null
    codexLimits?: ProviderRateLimits | null
    claudeAccounts?: AccountsSnapshot['claude']['accounts']
    codexAccounts?: AccountsSnapshot['codex']['accounts']
    inactiveClaudeAccounts?: InactiveAccountUsage[]
    inactiveCodexAccounts?: InactiveAccountUsage[]
  } = {}
): AccountsSnapshot {
  return {
    claude: {
      accounts: overrides.claudeAccounts ?? [],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} }
    },
    codex: {
      accounts: overrides.codexAccounts ?? [],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} }
    },
    rateLimits: {
      claude: overrides.claudeLimits ?? null,
      codex: overrides.codexLimits ?? null,
      claudeTarget: { runtime: 'host', wslDistro: null },
      codexTarget: { runtime: 'host', wslDistro: null },
      inactiveClaudeAccounts: overrides.inactiveClaudeAccounts ?? [],
      inactiveCodexAccounts: overrides.inactiveCodexAccounts ?? []
    }
  }
}

it('shows non-Claude usage without mistaking an old or malformed provider slot for data', () => {
  const oldHost = makeSnapshot()
  expect(getHomeUsageProviders(decodeAccountsSnapshot(oldHost))).toEqual([])

  const cursor = makeLimits({
    provider: 'cursor',
    status: 'ok',
    monthly: { usedPercent: 61, windowMinutes: 43_200, resetsAt: null, resetDescription: null }
  })
  expect(
    getHomeUsageProviders(
      decodeAccountsSnapshot({
        ...oldHost,
        rateLimits: { ...oldHost.rateLimits, cursor }
      })
    )
  ).toMatchObject([{ id: 'cursor', limits: { monthly: { usedPercent: 61 } } }])
  expect(
    getHomeUsageProviders(
      decodeAccountsSnapshot({
        ...oldHost,
        rateLimits: { ...oldHost.rateLimits, cursor: { ...cursor, provider: 'grok' } }
      })
    )
  ).toEqual([])
})

it('renders a provider from a newer host without adding it to Accounts or duplicating the card', () => {
  const snapshot = makeSnapshot()
  const provider = { ...makeLimits({ status: 'error' }), provider: 'new-provider' }
  const decoded = decodeAccountsSnapshot({
    ...snapshot,
    rateLimits: { ...snapshot.rateLimits, newProvider: provider, alias: provider }
  })
  expect(getHomeUsageProviders(decoded)).toMatchObject([{ id: 'new-provider' }])
})

const usageWindow = (usedPercent: number, resetsAt: number | null = null) => ({
  usedPercent,
  windowMinutes: 300,
  resetsAt,
  resetDescription: null
})

describe('hasActiveProviderUsage', () => {
  it.each([
    ['there are no rate limits at all', null, false],
    ['a session window has data', makeLimits({ status: 'ok', session: usageWindow(12) }), true],
    ['a successful fetch returned ok with empty windows', makeLimits({ status: 'ok' }), true],
    // No credentials.
    ['the provider is unavailable', makeLimits({ status: 'unavailable' }), false],
    ['the provider errored', makeLimits({ status: 'error', error: 'nope' }), false]
  ])('when %s', (_name, limits, expected) => {
    expect(hasActiveProviderUsage(limits)).toBe(expected)
  })
})

describe('hasRenderableUsage', () => {
  it('is true when the provider has at least one managed account', () => {
    const snapshot = makeSnapshot({
      claudeAccounts: [{ id: 'a', email: 'x@y.z' }]
    })
    expect(hasRenderableUsage(snapshot, 'claude')).toBe(true)
  })

  // The bug: system-default auth has zero managed accounts but real usage data,
  // and the home screen used to hide it entirely.
  it('is true with zero managed accounts when active rate-limit data exists (system default)', () => {
    const snapshot = makeSnapshot({
      codexLimits: makeLimits({
        provider: 'codex',
        status: 'ok',
        session: usageWindow(40)
      })
    })
    expect(hasRenderableUsage(snapshot, 'codex')).toBe(true)
  })

  it('is false with zero accounts and no usable rate-limit data', () => {
    const snapshot = makeSnapshot({
      claudeLimits: makeLimits({ status: 'unavailable' })
    })
    expect(hasRenderableUsage(snapshot, 'claude')).toBe(false)
    expect(hasRenderableUsage(makeSnapshot(), 'claude')).toBe(false)
  })
})

describe('getInactiveProviderUsage', () => {
  it('returns inactive usage using the runtime rateLimits payload shape', () => {
    const limits = makeLimits({
      status: 'ok',
      session: usageWindow(52)
    })
    const snapshot = makeSnapshot({
      inactiveClaudeAccounts: [
        { accountId: 'account-1', rateLimits: limits, updatedAt: 123, isFetching: false }
      ]
    })

    expect(getInactiveProviderUsage(snapshot, 'claude', 'account-1')?.rateLimits).toBe(limits)
  })
})

describe('getWindowResetLabel', () => {
  const now = 1_700_000_000_000
  const min = 60_000
  const hour = 60 * min
  const day = 24 * hour

  const makeWindow = (resetsAt: number | null) => usageWindow(13, resetsAt)

  it.each([
    ['there are no limits', null],
    ['there is no window', makeLimits({ status: 'ok' })],
    ['the window has no reset timestamp', makeLimits({ status: 'ok', session: makeWindow(null) })]
  ])('is null when %s', (_name, limits) => {
    expect(getWindowResetLabel(limits, 'session', now)).toBe(null)
  })

  it.each([
    ['session', 47 * min, 'Resets in 47m'],
    ['session', 3 * hour + 54 * min, 'Resets in 3h 54m'],
    ['weekly', 6 * day + 7 * hour, 'Resets in 6d 7h'],
    // Exact hours and days drop the zero remainder.
    ['session', 2 * hour, 'Resets in 2h'],
    ['weekly', 7 * day, 'Resets in 7d'],
    ['session', -min, 'Resets now']
  ] as const)('formats the %s window %i ms out as %s', (window, offset, label) => {
    const limits = makeLimits({ [window]: makeWindow(now + offset) })
    expect(getWindowResetLabel(limits, window, now)).toBe(label)
  })

  it('reads the requested window only', () => {
    const limits = makeLimits({ session: makeWindow(now + hour) })
    expect(getWindowResetLabel(limits, 'weekly', now)).toBe(null)
  })
})

describe('getUsageBarState', () => {
  it('keeps stale window data visible during a transient error', () => {
    const bar = getUsageBarState(
      makeLimits({
        status: 'error',
        error: 'temporarily unavailable',
        session: usageWindow(72)
      }),
      'session'
    )

    expect(bar).toEqual({ usedPercent: 72, unavailable: false, loading: false })
  })

  it('shows loading for a fetching provider without a window', () => {
    expect(getUsageBarState(makeLimits({ status: 'fetching' }), 'weekly')).toEqual({
      usedPercent: null,
      unavailable: false,
      loading: true
    })
  })
})
