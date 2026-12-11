// @vitest-environment happy-dom
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { z } from 'zod'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../src/renderer/src/store'
import { clearRuntimeCompatibilityCacheForTests } from '../../src/renderer/src/runtime/runtime-rpc-client'
import { replaceRuntimeEnvironmentRevisions } from '../../src/renderer/src/runtime/runtime-environment-revision'
import { QuirkyRuntimeService } from '../../src/main/runtime/quirky-runtime'
import { QuirkyRuntimeRpcServer } from '../../src/main/runtime/runtime-rpc'
import { makeStore } from '../../src/main/runtime/runtime-rpc-worktree-store-fixtures'
import { readHostStatsTokenAnalytics } from '../../src/main/usage/host-stats-token-analytics'
import { getLocalUsageDay } from '../../src/main/usage/usage-calendar-range'
import { filterUsageDaily } from '../../src/main/usage/usage-scope-filters'
import type { PreloadApi } from '../../src/preload/api-types'
import { decodePairingOffer } from '../../src/shared/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/paired-runtime-connection'
import {
  sendRemoteRuntimeRequest,
  subscribeRemoteRuntimeRequest
} from '../../src/shared/remote-runtime-client'
import {
  addEnvironmentFromPairingCode,
  resolveEnvironment,
  updateEnvironmentFromPairingCode
} from '../../src/shared/runtime-environment-store'
import {
  getPreferredPairedRuntimeConnection,
  redactRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../src/shared/runtime-environments'
import {
  STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY,
  type StatsTokenAnalytics
} from '../../src/shared/stats-token-analytics'
import { ActiveSettingsSectionProvider } from '../../src/renderer/src/components/settings/SettingsSection'
import { resolveSettingsHostScope } from '../../src/renderer/src/components/settings/settings-host-scope'
import { renderStatsSettingsSection } from '../../src/renderer/src/components/settings/settings-interface-secondary-section-renderers'

const timeout = 5_000
const heading = 'Workspace token usage (last 30 days)'
const loading = 'Reading host token analytics…'
const studioUsage = '451 tokens · 2 sessions · $1.25'
const travelUsage = '862 tokens · 2 sessions · $1.25'
const workspaceLabel = 'synthetic-workspace-label'
const originalState = useAppStore.getState()
const originalApi = window.api
const querySchema = z.object({
  scope: z.enum(['quirky', 'all']),
  range: z.enum(['7d', '30d', '90d', 'all'])
})

function usageEndpoint(tokens: number) {
  const day = getLocalUsageDay(new Date().toISOString()) ?? ''
  const rows = [
    { day, tokens, worktreeId: 'synthetic-worktree' },
    { day, tokens: 7_777, worktreeId: null },
    { day: '2000-01-01', tokens: 8_888, worktreeId: 'synthetic-worktree' }
  ]
  return {
    async call(method: string, params?: unknown) {
      const { scope, range } = querySchema.parse(params)
      if (method === 'claudeUsage:getSummary') {
        return {
          sessions: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0
        }
      }
      if (method === 'codexUsage:getSummary') {
        const totalTokens = filterUsageDaily(rows, scope, range).reduce(
          (sum, row) => sum + row.tokens,
          0
        )
        return { sessions: 2, totalTokens, estimatedCostUsd: 1.25, topProject: workspaceLabel }
      }
      return { sessions: 0, totalTokens: 0 }
    }
  }
}

function pairing(server: QuirkyRuntimeRpcServer, scope: 'runtime' | 'mobile') {
  const offer = server.createPairingOffer({ address: '127.0.0.1', reach: 'this-computer', scope })
  if (!offer.available) {
    throw new Error('Loopback Stats fixture pairing is unavailable')
  }
  return offer.pairingUrl
}

function settings(environmentId: string) {
  const { runtimeEnvironments, runtimeEnvironmentCatalogHydrated } = useAppStore.getState()
  const settingsHostScope = resolveSettingsHostScope({
    choice: { kind: 'environment', environmentId },
    defaultEnvironmentId: null,
    savedEnvironmentIds: runtimeEnvironments.map(({ id }) => id),
    catalogHydrated: runtimeEnvironmentCatalogHydrated
  })
  return createElement(
    ActiveSettingsSectionProvider,
    { value: 'stats' },
    renderStatsSettingsSection({
      model: { settingsHostScope, runtimeEnvironments },
      navigation: { getSectionSearchEntries: () => [] },
      view: { isSectionMounted: () => true }
    })
  )
}

describe('selected paired owner Stats', () => {
  let root: string
  let clientPath: string
  const servers: QuirkyRuntimeRpcServer[] = []
  const requests: { selector: string; method: string }[] = []
  const localRead = vi.fn(async () => undefined)
  const subscriptions = new Map<string, AbortController>()

  function connection(selector: string, expectedPairingRevision?: number) {
    const environment = resolveEnvironment(clientPath, selector)
    if (
      expectedPairingRevision !== undefined &&
      expectedPairingRevision !== environment.pairingRevision
    ) {
      throw new Error('The fixture pairing was replaced')
    }
    return getPreferredPairedRuntimeConnection(environment)
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'quirky-stats-owner-'))
    clientPath = join(root, 'viewer')
    await mkdir(clientPath)
    const runtimeEnvironments: Pick<
      PreloadApi['runtimeEnvironments'],
      'call' | 'subscribe' | 'cancelSubscription'
    > = {
      async call(args) {
        requests.push({ selector: args.selector, method: args.method })
        return sendRemoteRuntimeRequest(
          connection(args.selector, args.expectedEnvironmentPairingRevision),
          args.method,
          args.params,
          timeout
        )
      },
      async subscribe(args, callbacks) {
        const controller = new AbortController()
        if (args.subscriptionId) {
          subscriptions.set(args.subscriptionId, controller)
        }
        requests.push({ selector: args.selector, method: args.method })
        try {
          const subscription = await subscribeRemoteRuntimeRequest(
            connection(args.selector, args.expectedEnvironmentPairingRevision),
            args.method,
            args.params,
            timeout,
            { ...callbacks, onError: (error) => callbacks.onError?.(error) },
            { signal: controller.signal }
          )
          return {
            unsubscribe: subscription.close,
            sendBinary: subscription.sendBinary
          }
        } finally {
          if (args.subscriptionId) {
            subscriptions.delete(args.subscriptionId)
          }
        }
      },
      async cancelSubscription({ subscriptionId }) {
        subscriptions.get(subscriptionId)?.abort()
      }
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { runtimeEnvironments, runtime: { call: localRead } }
    })
    useAppStore.setState({ fetchStatsSummary: localRead })
  })

  afterEach(async () => {
    cleanup()
    const completedRequests = requests.splice(0)
    const attemptedLocalRead = localRead.mock.calls.length > 0
    localRead.mockClear()
    await Promise.all(servers.splice(0).map((server) => server.stop()))
    await rm(root, { recursive: true, force: true })
    replaceRuntimeEnvironmentRevisions([])
    clearRuntimeCompatibilityCacheForTests()
    useAppStore.setState(originalState, true)
    Object.defineProperty(window, 'api', { configurable: true, value: originalApi })
    vi.restoreAllMocks()
    expect(attemptedLocalRead).toBe(false)
    expect(
      completedRequests.filter(
        ({ method }) => !['status.get', 'stats.summary', 'stats.tokenAnalytics'].includes(method)
      )
    ).toEqual([])
  })

  async function startOwner(name: string, tokens: number) {
    const userDataPath = join(root, name)
    await mkdir(userDataPath)
    // SAFETY: only the fixture's workspace settings are read by these loopback runtimes.
    const runtime = new QuirkyRuntimeService(makeStore() as never)
    const read = () => readHostStatsTokenAnalytics(usageEndpoint(tokens))
    runtime.setStatsTokenAnalyticsReader(read)
    const server = new QuirkyRuntimeRpcServer({
      runtime,
      userDataPath,
      enableWebSocket: true,
      pinnedBindHost: '127.0.0.1',
      wsPort: 0
    })
    servers.push(server)
    await server.start()
    return { server, runtime, read, pairingCode: pairing(server, 'runtime') }
  }

  function publish(...environments: KnownRuntimeEnvironment[]) {
    useAppStore.getState().setRuntimeEnvironments(environments.map(redactRuntimeEnvironment))
  }

  it('renders only the selected owner even when the first owner answers after the switch', async () => {
    const studio = await startOwner('Studio', 451)
    const travel = await startOwner('Travel', 862)
    const savedStudio = addEnvironmentFromPairingCode(clientPath, {
      name: 'Studio',
      pairingCode: studio.pairingCode
    })
    const savedTravel = addEnvironmentFromPairingCode(clientPath, {
      name: 'Travel',
      pairingCode: travel.pairingCode
    })
    publish(savedStudio, savedTravel)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const replied = Promise.withResolvers<void>()
    studio.runtime.setStatsTokenAnalyticsReader(async () => {
      entered.resolve()
      try {
        await release.promise
        return await studio.read()
      } finally {
        replied.resolve()
      }
    })
    const view = render(settings(savedStudio.id))
    try {
      expect(screen.getByText('Studio')).toBeTruthy()
      expect(screen.getByText(loading)).toBeTruthy()
      await entered.promise
      view.rerender(settings(savedTravel.id))
      expect(screen.getByText('Travel')).toBeTruthy()
      expect(screen.queryByText('Studio')).toBeNull()
      expect(await screen.findByText(travelUsage)).toBeTruthy()
      await act(async () => {
        release.resolve()
        await replied.promise
      })
      expect(screen.queryByText(studioUsage)).toBeNull()
      expect(screen.getByText(travelUsage)).toBeTruthy()
    } finally {
      release.resolve()
    }
    view.rerender(settings(savedStudio.id))
    expect(await screen.findByText(studioUsage)).toBeTruthy()
    expect(screen.queryByText(travelUsage)).toBeNull()
    expect(screen.queryByText(workspaceLabel)).toBeNull()
    expect(screen.queryByTestId('usage-provider-select')).toBeNull()

    const reply = await sendRemoteRuntimeRequest(
      connection(savedStudio.id),
      'stats.tokenAnalytics',
      undefined,
      timeout
    )
    expect(reply.ok && reply.result).toEqual([
      { agent: 'claude', sessions: 0, tokens: 0, estimatedCostUsd: null },
      { agent: 'codex', sessions: 2, tokens: 451, estimatedCostUsd: 1.25 },
      { agent: 'opencode', sessions: 0, tokens: 0, estimatedCostUsd: null },
      { agent: 'muse', sessions: 0, tokens: 0, estimatedCostUsd: null }
    ])
    for (const owner of [studio, travel]) {
      const phone = pairedRuntimeConnectionFromOffer(
        decodePairingOffer(pairing(owner.server, 'mobile'))
      )
      await expect(
        sendRemoteRuntimeRequest(phone, 'stats.tokenAnalytics', undefined, timeout)
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
  })

  it('drops a visible snapshot on same-slot re-pair and never asks the older owner for analytics', async () => {
    const studio = await startOwner('Studio', 451)
    const older = await startOwner('Legacy', 862)
    const getStatus = older.runtime.getStatus.bind(older.runtime)
    vi.spyOn(older.runtime, 'getStatus').mockImplementation(() => {
      const status = getStatus()
      return {
        ...status,
        capabilities: status.capabilities?.filter(
          (capability) => capability !== STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY
        )
      }
    })
    const saved = addEnvironmentFromPairingCode(clientPath, {
      name: 'Studio slot',
      pairingCode: studio.pairingCode
    })
    publish(saved)
    const view = render(settings(saved.id))
    expect(await screen.findByText(studioUsage)).toBeTruthy()
    const priorRequests = requests.length
    const replacement = updateEnvironmentFromPairingCode(clientPath, saved.id, {
      pairingCode: older.pairingCode
    })
    act(() => publish(replacement))
    expect(screen.queryByText(studioUsage)).toBeNull()
    expect(screen.getByText(loading)).toBeTruthy()
    expect(
      await screen.findByText('Update Quirky on this host to view token analytics.')
    ).toBeTruthy()
    expect(screen.getByText('Studio slot')).toBeTruthy()
    expect(screen.queryByText(heading)).toBeNull()
    expect(
      requests.slice(priorRequests).some(({ method }) => method === 'stats.tokenAnalytics')
    ).toBe(false)

    act(() => publish())
    view.rerender(settings(saved.id))
    expect(screen.getByText(/This server is no longer saved/)).toBeTruthy()
    expect(screen.queryByText('Update Quirky on this host to view token analytics.')).toBeNull()
  })

  it('rejects a downgraded reply shape without treating it as empty or using another owner', async () => {
    const travel = await startOwner('Travel', 862)
    // SAFETY: the fixture deliberately models a peer that advertises v1 but sends an older shape.
    const oldShape = [
      { agent: 'codex', sessions: 2, tokens: 862 }
    ] as unknown as StatsTokenAnalytics
    vi.spyOn(travel.runtime, 'getStatsTokenAnalytics')
      .mockResolvedValueOnce(oldShape)
      .mockResolvedValueOnce([])
    const saved = addEnvironmentFromPairingCode(clientPath, {
      name: 'Travel',
      pairingCode: travel.pairingCode
    })
    publish(saved)
    const view = render(settings(saved.id))
    expect(await screen.findByText('Token analytics are unavailable from this host.')).toBeTruthy()
    expect(screen.queryByText(heading)).toBeNull()
    expect(screen.queryByText(travelUsage)).toBeNull()
    view.unmount()

    render(settings(saved.id))
    expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.queryByText('Token analytics are unavailable from this host.')).toBeNull()
  })
})
