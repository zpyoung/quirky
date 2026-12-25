import { z } from 'zod'
import { ClaudeUsageStore } from '../claude-usage/store'
import { CodexUsageStore } from '../codex-usage/store'
import { MuseUsageStore } from '../muse-usage/store'
import { OpenCodeUsageStore } from '../opencode-usage/store'
import type { UsageWorktreeSource } from './usage-provider-store-lifecycle'
import {
  USAGE_PROVIDERS,
  type UsageProvider,
  type UsageQuery,
  type UsageServiceEndpoint
} from './usage-service-protocol'
import { stopUsageScanWorker } from './usage-scan-worker-spawn'

const range = z.object({
  scope: z.enum(['quirky', 'all']),
  range: z.enum(['7d', '30d', '90d', 'all'])
})
const sessionRange = range.extend({ limit: z.number().optional() })
const breakdownRange = range.extend({ kind: z.enum(['model', 'project']) })
const toggle = z.object({ enabled: z.boolean() })
const refresh = z.object({ force: z.boolean().optional() }).optional()
const automationLookup = z.object({
  worktreeId: z.string().nullable(),
  terminalSessionId: z.string().nullable(),
  startedAt: z.number().nullable(),
  completedAt: z.number().nullable(),
  wholeSession: z.boolean().optional()
})

type ProviderStore = ClaudeUsageStore | CodexUsageStore | OpenCodeUsageStore | MuseUsageStore
type UsageHandler = (params: unknown) => unknown

function providerQueries(store: ProviderStore): Record<UsageQuery, UsageHandler> {
  return {
    getScanState: () => store.getScanState(),
    setEnabled: (params) => store.setEnabled(toggle.parse(params).enabled),
    refresh: (params) => store.refresh(refresh.parse(params)?.force ?? false),
    getSnapshot: (params) => {
      const { scope, range: period, limit } = sessionRange.parse(params)
      return store.getSnapshot(scope, period, limit)
    },
    getSummary: (params) => {
      const { scope, range: period } = range.parse(params)
      return store.getSummary(scope, period)
    },
    getDaily: (params) => {
      const { scope, range: period } = range.parse(params)
      return store.getDaily(scope, period)
    },
    getBreakdown: (params) => {
      const { scope, range: period, kind } = breakdownRange.parse(params)
      return store.getBreakdown(scope, period, kind)
    },
    getRecentSessions: (params) => {
      const { scope, range: period, limit } = sessionRange.parse(params)
      return store.getRecentSessions(scope, period, limit)
    }
  }
}

export function createUsageService(
  source: UsageWorktreeSource,
  userDataPath: string,
  readProfileDirs?: () => Promise<string[]>
): UsageServiceEndpoint {
  const stores = {
    claudeUsage: new ClaudeUsageStore(source, userDataPath, readProfileDirs),
    codexUsage: new CodexUsageStore(source, userDataPath),
    openCodeUsage: new OpenCodeUsageStore(source, userDataPath),
    museUsage: new MuseUsageStore(source, userDataPath)
  }
  const handlers = new Map<string, UsageHandler>()
  const allStores = Object.values(stores)
  const register = (provider: UsageProvider, method: string, handler: UsageHandler): void => {
    handlers.set(`${provider}:${method}`, async (params) => {
      await stores[provider].whenLoaded()
      return handler(params)
    })
  }
  for (const provider of USAGE_PROVIDERS) {
    for (const [method, handler] of Object.entries(providerQueries(stores[provider]))) {
      register(provider, method, handler)
    }
  }
  register('claudeUsage', 'getAutomationRunUsage', (params) =>
    stores.claudeUsage.getAutomationRunUsage(automationLookup.parse(params))
  )
  register('codexUsage', 'getAutomationRunUsage', (params) =>
    stores.codexUsage.getAutomationRunUsage(automationLookup.parse(params))
  )

  const active = new Set<Promise<unknown>>()
  let stopping: Promise<void> | undefined
  return {
    async call(method, params) {
      const handler = handlers.get(method)
      if (!handler || stopping) {
        throw new Error('Usage operation is unavailable.')
      }
      const operation = Promise.resolve(handler(params))
      active.add(operation)
      try {
        return await operation
      } finally {
        active.delete(operation)
      }
    },
    stop() {
      stopping ??= (async () => {
        for (const store of allStores) {
          store.stopScanAdmission()
        }
        await stopUsageScanWorker()
        await Promise.allSettled(active)
        await Promise.all(allStores.map((store) => store.flush()))
      })()
      return stopping
    }
  }
}
