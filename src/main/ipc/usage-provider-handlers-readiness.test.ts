import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ClaudeUsagePersistedState } from '../claude-usage/types'
import type { UsageCacheSplitResult } from '../usage/usage-source-cache-file'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, args?: unknown) => unknown>())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, args?: unknown) => unknown) => {
      handlers.set(channel, handler)
    }
  }
}))

vi.mock('../usage/usage-scan-worker-spawn', () => ({
  scanClaudeUsageFilesViaWorker: vi.fn(),
  scanCodexUsageFilesViaWorker: vi.fn(),
  scanOpenCodeUsageDatabasesViaWorker: vi.fn(),
  scanMuseUsageFilesViaWorker: vi.fn(),
  splitUsageCacheFileViaWorker: vi.fn(),
  stopUsageScanWorker: vi.fn()
}))

import { CodexUsageStore } from '../codex-usage/store'
import { createUsageService } from '../usage/usage-service'
import type { UsageServiceEndpoint } from '../usage/usage-service-protocol'
import {
  scanClaudeUsageFilesViaWorker,
  splitUsageCacheFileViaWorker
} from '../usage/usage-scan-worker-spawn'
import { registerUsageProviderHandlers } from './usage-provider-handlers'

let directory: string
let service: UsageServiceEndpoint | undefined
let releasePending: (() => void)[]

function historicalState(): ClaudeUsagePersistedState {
  return {
    schemaVersion: 6,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [],
    dailyAggregates: [
      {
        day: '2026-10-09',
        model: null,
        projectKey: 'unscoped',
        projectLabel: 'Unknown location',
        repoId: null,
        worktreeId: null,
        turnCount: 1,
        zeroCacheReadTurnCount: 1,
        inputTokens: 7,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cacheWrite1hTokens: 0
      }
    ],
    scanState: {
      enabled: false,
      lastScanStartedAt: null,
      lastScanCompletedAt: 1,
      lastScanError: null
    }
  }
}

const backingStore = { getRepos: () => [], getAllWorktreeMeta: () => ({}) }

function reportText(state: ClaudeUsagePersistedState): string {
  const { processedFiles: _files, ...report } = state
  return JSON.stringify(report)
}

function invoke(channel: string, args?: unknown): unknown {
  const handler = handlers.get(channel)
  if (!handler) {
    throw new Error(`No registered usage handler for ${channel}.`)
  }
  return handler({}, args)
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-usage-ipc-readiness-'))
  service = undefined
  releasePending = []
  handlers.clear()
  vi.mocked(scanClaudeUsageFilesViaWorker).mockReset()
  vi.mocked(splitUsageCacheFileViaWorker).mockReset()
})

afterEach(async () => {
  releasePending.forEach((release) => release())
  await service?.stop()
  rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('awaits loading before the first disabled cached snapshot and all historical queries', async () => {
  const cached = historicalState()
  writeFileSync(
    join(directory, 'quirky-claude-usage.json'),
    `${JSON.stringify(cached)}${' '.repeat(9 * 1024 * 1024)}`
  )
  const pending = Promise.withResolvers<UsageCacheSplitResult>()
  releasePending.push(() => pending.resolve({ reportText: reportText(cached), migrated: false }))
  vi.mocked(splitUsageCacheFileViaWorker).mockReturnValueOnce(pending.promise)
  service = createUsageService(backingStore, directory)
  registerUsageProviderHandlers(service)
  const settled = vi.fn()
  const args = { scope: 'all', range: 'all', limit: 7, kind: 'model' }
  const requests = [
    'getSnapshot',
    'getScanState',
    'getSummary',
    'getDaily',
    'getBreakdown',
    'getRecentSessions'
  ].map((query) =>
    Promise.resolve(invoke(`claudeUsage:${query}`, args)).then((value) => {
      settled()
      return value
    })
  )
  await nextTurn()
  expect(settled).not.toHaveBeenCalled()
  expect(scanClaudeUsageFilesViaWorker).not.toHaveBeenCalled()
  pending.resolve({ reportText: reportText(cached), migrated: false })
  const [snapshot, scanState, summary, daily] = await Promise.all(requests)
  expect(snapshot).toMatchObject({
    scanState: { enabled: false, isScanning: false, hasAnyClaudeData: true },
    summary: { turns: 1, inputTokens: 7 }
  })
  expect(scanState).toMatchObject({ enabled: false, isScanning: false, hasAnyClaudeData: true })
  expect(summary).toMatchObject({ turns: 1, inputTokens: 7 })
  expect(daily).toEqual([
    { day: '2026-10-09', inputTokens: 7, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }
  ])
  expect(scanClaudeUsageFilesViaWorker).not.toHaveBeenCalled()
})

it('does not start a scan if tracking is disabled while the host catalog is in flight', async () => {
  const context = Promise.withResolvers<typeof backingStore>()
  const requested = Promise.withResolvers<void>()
  releasePending.push(() => context.resolve(backingStore))
  service = createUsageService(() => {
    requested.resolve()
    return context.promise
  }, directory)
  registerUsageProviderHandlers(service)
  await invoke('claudeUsage:setEnabled', { enabled: true })

  const refresh = invoke('claudeUsage:refresh', { force: true })
  await requested.promise
  await invoke('claudeUsage:setEnabled', { enabled: false })
  context.resolve(backingStore)
  await expect(refresh).resolves.toMatchObject({ enabled: false, lastScanStartedAt: null })
  expect(scanClaudeUsageFilesViaWorker).not.toHaveBeenCalled()
})

it('keeps a loaded provider snapshot synchronous for direct callers', () => {
  const codexUsage = new CodexUsageStore(backingStore, directory)
  const loaded = vi.spyOn(codexUsage, 'whenLoaded')
  const snapshot = codexUsage.getSnapshot('all', 'all', 3)
  const scanState = codexUsage.getScanState()
  expect(snapshot).not.toBeInstanceOf(Promise)
  expect(scanState).not.toBeInstanceOf(Promise)
  expect(loaded).not.toHaveBeenCalled()
  expect(snapshot.summary.hasAnyCodexData).toBe(false)
})
