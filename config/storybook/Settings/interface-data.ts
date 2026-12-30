import { useLayoutEffect, useState } from 'react'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import type { ClaudeUsageSnapshot } from '../../../src/shared/claude-usage-types'
import type { MuseUsageSnapshot } from '../../../src/shared/muse-usage-types'
import type { OpenCodeUsageSnapshot } from '../../../src/shared/opencode-usage-types'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'

export function interfaceSettings(): GlobalSettings {
  return getDefaultSettings('/home/story')
}

export function useInterfaceSettings(initial: Partial<GlobalSettings> = {}) {
  const [settings, setSettings] = useState(() => ({ ...interfaceSettings(), ...initial }))
  const updateSettings = (patch: Partial<GlobalSettings>): void => {
    setSettings((current) => ({ ...current, ...patch }))
  }
  return { settings, updateSettings }
}

type ScopedApi = Partial<{ [Key in keyof Window['api']]: Partial<Window['api'][Key]> }>
type Fixture = { store?: Partial<AppState>; api?: ScopedApi; cleanup?: () => void }

type UsageProvider = 'claude' | 'opencode' | 'muse'
export type UsageScan = 'disabled' | 'running' | 'failed' | 'empty' | 'populated'
type UsageSelection = Pick<ClaudeUsageSnapshot['summary'], 'scope' | 'range'>
type UsageScanState = Omit<ClaudeUsageSnapshot['scanState'], 'hasAnyClaudeData'>

const usageTimestamp = '2026-11-05T12:00:00.000Z'
const usageProject = 'Design system'
const session = {
  lastActiveAt: usageTimestamp,
  durationMinutes: 18,
  projectLabel: usageProject
}
const claudeTokens = {
  inputTokens: 18_000,
  outputTokens: 4_000,
  cacheReadTokens: 27_000,
  cacheWriteTokens: 2_000
}
const claudeModel = 'claude-sonnet-4-6'
const openCodeModel = 'gpt-5'
const museModel = 'gemini-3-pro'
const eventTokens = {
  inputTokens: 35_000,
  cachedInputTokens: 7_500,
  outputTokens: 7_000,
  reasoningOutputTokens: 1_200,
  totalTokens: 42_000
}

function usageDetails<
  Tokens extends object,
  Activity extends object,
  Breakdown extends object,
  Session extends object
>(
  model: string,
  tokens: Tokens,
  activity: Activity,
  breakdownFields: Breakdown,
  sessionFields: Session
) {
  const breakdown = { ...tokens, ...activity, ...breakdownFields, sessions: 1 }
  return {
    daily: [{ ...tokens, day: usageTimestamp.slice(0, 10) }],
    modelBreakdown: [{ ...breakdown, key: model, label: model }],
    projectBreakdown: [{ ...breakdown, key: usageProject, label: usageProject }],
    recentSessions: [
      {
        ...session,
        ...tokens,
        ...activity,
        ...sessionFields,
        sessionId: `storybook-${model}`,
        model
      }
    ]
  }
}

function createUsageBridge<ScanState, Snapshot>(
  initial: UsageScan,
  provider: string,
  scanStateFor: (state: UsageScanState, hasData: boolean) => ScanState,
  snapshotFor: (selection: UsageSelection, scanState: ScanState, hasData: boolean) => Snapshot
) {
  const timestamp = Date.parse(usageTimestamp)
  let mode = initial
  const scanState = (): ScanState =>
    scanStateFor(
      {
        enabled: mode !== 'disabled',
        isScanning: mode === 'running',
        lastScanStartedAt: mode === 'disabled' ? null : timestamp,
        lastScanCompletedAt: mode === 'disabled' || mode === 'running' ? null : timestamp,
        lastScanError: mode === 'failed' ? `Unable to read the ${provider} usage logs.` : null
      },
      mode === 'populated'
    )

  return {
    initialScanState: scanState(),
    api: {
      getScanState: async () => scanState(),
      getSnapshot: async (selection: UsageSelection) =>
        snapshotFor(selection, scanState(), mode === 'populated'),
      setEnabled: async ({ enabled }: { enabled: boolean }) => {
        mode = enabled ? 'empty' : 'disabled'
        return scanState()
      },
      refresh: async (options?: { force?: boolean }) => {
        if (mode === 'running') {
          // Keep the initial scan pending without a timer or a late store write.
          return new Promise<ScanState>(() => {})
        }
        if (mode === 'failed' && options?.force) {
          mode = 'populated'
        }
        return scanState()
      }
    }
  }
}

export function usageAnalyticsFixture(provider: string, scan: UsageScan): Fixture {
  const modeFor = (name: UsageProvider): UsageScan => (name === provider ? scan : 'disabled')
  const noDetails = { daily: [], modelBreakdown: [], projectBreakdown: [], recentSessions: [] }
  const claude = createUsageBridge<ClaudeUsageSnapshot['scanState'], ClaudeUsageSnapshot>(
    modeFor('claude'),
    'Claude',
    (state, hasAnyClaudeData) => ({ ...state, hasAnyClaudeData }),
    ({ scope, range }, scanState, hasData) => {
      const tokens = hasData
        ? claudeTokens
        : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
      const cost = 0.18
      return {
        scanState,
        summary: {
          ...tokens,
          scope,
          range,
          sessions: hasData ? 1 : 0,
          turns: hasData ? 12 : 0,
          zeroCacheReadTurns: hasData ? 3 : 0,
          cacheReuseRate: hasData ? 0.6 : null,
          estimatedCostUsd: hasData ? cost : null,
          hasUnpricedModels: false,
          topModel: hasData ? claudeModel : null,
          topProject: hasData ? usageProject : null,
          hasAnyClaudeData: hasData
        },
        ...(hasData
          ? usageDetails(
              claudeModel,
              tokens,
              { turns: 12 },
              { estimatedCostUsd: cost },
              { branch: 'design-tokens' }
            )
          : noDetails)
      }
    }
  )
  const emptyEventTokens = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
  const openCode = createUsageBridge<OpenCodeUsageSnapshot['scanState'], OpenCodeUsageSnapshot>(
    modeFor('opencode'),
    'OpenCode',
    (state, hasAnyOpenCodeData) => ({ ...state, hasAnyOpenCodeData }),
    ({ scope, range }, scanState, hasData) => {
      const cost = 0.24
      return {
        scanState,
        summary: {
          ...(hasData ? eventTokens : emptyEventTokens),
          scope,
          range,
          sessions: hasData ? 1 : 0,
          events: hasData ? 22 : 0,
          estimatedCostUsd: hasData ? cost : null,
          topModel: hasData ? openCodeModel : null,
          topProject: hasData ? usageProject : null,
          hasAnyOpenCodeData: hasData
        },
        ...(hasData
          ? usageDetails(openCodeModel, eventTokens, { events: 22 }, { estimatedCostUsd: cost }, {})
          : noDetails)
      }
    }
  )
  const muse = createUsageBridge<MuseUsageSnapshot['scanState'], MuseUsageSnapshot>(
    modeFor('muse'),
    'Muse',
    (state, hasAnyMuseData) => ({ ...state, hasAnyMuseData }),
    ({ scope, range }, scanState, hasData) => ({
      scanState,
      summary: {
        ...(hasData ? eventTokens : emptyEventTokens),
        scope,
        range,
        sessions: hasData ? 1 : 0,
        events: hasData ? 16 : 0,
        topModel: hasData ? museModel : null,
        topProject: hasData ? usageProject : null,
        hasAnyMuseData: hasData
      },
      ...(hasData ? usageDetails(museModel, eventTokens, { events: 16 }, {}, {}) : noDetails)
    })
  )
  return {
    store: {
      claudeUsageScanState: claude.initialScanState,
      claudeUsageSummary: null,
      claudeUsageDaily: [],
      claudeUsageModelBreakdown: [],
      claudeUsageProjectBreakdown: [],
      claudeUsageRecentSessions: [],
      claudeUsageScope: 'quirky',
      claudeUsageRange: '30d',
      openCodeUsageScanState: openCode.initialScanState,
      openCodeUsageSummary: null,
      openCodeUsageDaily: [],
      openCodeUsageModelBreakdown: [],
      openCodeUsageProjectBreakdown: [],
      openCodeUsageRecentSessions: [],
      openCodeUsageScope: 'quirky',
      openCodeUsageRange: '30d',
      museUsageScanState: muse.initialScanState,
      museUsageSummary: null,
      museUsageDaily: [],
      museUsageModelBreakdown: [],
      museUsageProjectBreakdown: [],
      museUsageRecentSessions: [],
      museUsageScope: 'quirky',
      museUsageRange: '30d'
    },
    api: {
      claudeUsage: claude.api,
      openCodeUsage: openCode.api,
      museUsage: muse.api,
      shell: { openUrl: async () => {} },
      ui: { writeClipboardImage: async () => {} }
    }
  }
}

let originalBridge: PropertyDescriptor | undefined
let firstBridge: Window['api'] | undefined
const installedBridges = new Set<object>()

function installInterfaceApi(api: ScopedApi): () => void {
  if (installedBridges.size === 0) {
    originalBridge = Object.getOwnPropertyDescriptor(window, 'api')
    firstBridge = window.api
  }
  const originalSections = Object.entries(firstBridge ?? {})
  const sections = Object.fromEntries(
    Object.entries(api).map(([key, value]) => [
      key,
      { ...originalSections.find(([name]) => name === key)?.[1], ...value }
    ])
  )
  const bridge = { ...firstBridge, ...sections }
  installedBridges.add(bridge)
  Object.defineProperty(window, 'api', { configurable: true, value: bridge })
  return () => {
    // Child passive cleanups still use their bridge after this layout cleanup.
    queueMicrotask(() => {
      installedBridges.delete(bridge)
      if (window.api !== bridge) {
        return
      }
      const previous = [...installedBridges].at(-1)
      if (previous) {
        Object.defineProperty(window, 'api', { configurable: true, value: previous })
      } else if (originalBridge) {
        Object.defineProperty(window, 'api', originalBridge)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    })
  }
}

export function useInterfaceFixture(initialize: () => Fixture): boolean {
  const [fixture] = useState(() => initialize)
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const { store, api, cleanup } = fixture()
    const original = useAppStore.getState()
    const keys = Object.keys(store ?? {})
    const previous = Object.fromEntries(
      Object.entries(original).filter(([key]) => keys.includes(key))
    )
    const restoreApi = api ? installInterfaceApi(api) : undefined
    if (store) {
      useAppStore.setState(store)
    }
    setReady(true)
    return () => {
      if (store) {
        useAppStore.setState(previous)
      }
      cleanup?.()
      restoreApi?.()
    }
  }, [fixture])
  return ready
}
