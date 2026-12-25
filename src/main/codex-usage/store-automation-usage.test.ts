import { describe, expect, it, vi } from 'vitest'
import type { CodexUsagePersistedState } from './types'
import { scanCodexUsageFilesViaWorker } from '../usage/usage-scan-worker-spawn'
import {
  createStoreWithState,
  createWorktreeUsageSession,
  setupCodexUsageStoreEnv
} from './store-test-harness'

vi.mock('../usage/usage-scan-worker-spawn', () => ({
  scanCodexUsageFilesViaWorker: vi.fn(),
  splitUsageCacheFileViaWorker: vi.fn()
}))

describe('CodexUsageStore', () => {
  setupCodexUsageStoreEnv()

  it('returns automation usage for a single matching worktree session', async () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const store = createStoreWithState({
      scanState: {
        enabled: true,
        lastScanStartedAt: 1,
        lastScanCompletedAt: 2,
        lastScanError: null
      },
      sessions: [createWorktreeUsageSession(worktreeId)]
    })
    const refreshMock = vi.fn().mockResolvedValue({
      enabled: true,
      isScanning: false,
      lastScanStartedAt: 1,
      lastScanCompletedAt: 2,
      lastScanError: null,
      hasAnyCodexData: true
    })
    ;(store as unknown as { refresh: typeof store.refresh }).refresh = refreshMock
    const completedAt = new Date('2026-04-10T15:06:00.000Z').getTime()
    const request = {
      worktreeId,
      terminalSessionId: 'tab-1',
      startedAt: new Date('2026-04-10T14:59:00.000Z').getTime(),
      completedAt
    }

    const usage = await store.getAutomationRunUsage(request)

    expect(usage.status).toBe('known')
    expect(usage.providerSessionId).toBe('session-1')
    expect(usage.cacheReadTokens).toBe(400)
    expect(usage.reasoningOutputTokens).toBe(100)
    expect(usage.estimatedCostUsd).toBeCloseTo(0.0033)
    expect(refreshMock).toHaveBeenCalledWith(true)

    ;(store as unknown as { state: CodexUsagePersistedState }).state.scanState.lastScanCompletedAt =
      completedAt + 1000
    refreshMock.mockClear()
    await store.getAutomationRunUsage(request)

    expect(refreshMock).toHaveBeenCalledWith(false)
  })

  it('prices the whole session apart, and says when a model has no price', async () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const session = createWorktreeUsageSession(worktreeId)
    const [tokens] = session.modelBreakdown
    const store = createStoreWithState({
      scanState: {
        enabled: true,
        lastScanStartedAt: 1,
        lastScanCompletedAt: 2,
        lastScanError: null
      },
      sessions: [
        {
          ...session,
          hasMixedModels: true,
          // the second priced row was used outside the worktree
          modelBreakdown: [
            { ...tokens, inputTokens: 2000, cachedInputTokens: 800, outputTokens: 500 },
            { ...tokens, modelKey: 'unheard-of', modelLabel: 'unheard-of' }
          ]
        }
      ]
    })
    vi.spyOn(store, 'refresh').mockResolvedValue({
      enabled: true,
      isScanning: false,
      lastScanStartedAt: 1,
      lastScanCompletedAt: 2,
      lastScanError: null,
      hasAnyCodexData: true
    })
    const request = {
      worktreeId,
      terminalSessionId: 'session-1',
      startedAt: Date.now(),
      completedAt: Date.now()
    }

    const usage = await store.getAutomationRunUsage({ ...request, wholeSession: true })
    expect(usage.estimatedCostUsd).toBeCloseTo(0.0033)
    expect(usage.wholeSession).toEqual({ costUsd: expect.closeTo(0.0066), isPartial: true })
    expect(await store.getAutomationRunUsage(request)).not.toHaveProperty('wholeSession')
  })

  it('forces one scan per run and stops re-forcing after a failed attempt', async () => {
    const completedAt = new Date('2026-04-10T15:06:00.000Z').getTime()
    const scanError = 'EMFILE: too many open files'
    const failedScanState = (lastScanStartedAt: number) => ({
      enabled: true,
      lastScanStartedAt,
      lastScanCompletedAt: completedAt - 60_000,
      lastScanError: scanError
    })
    const scanStateResult = {
      enabled: true,
      isScanning: false,
      lastScanStartedAt: completedAt - 60_000,
      lastScanCompletedAt: completedAt - 60_000,
      lastScanError: scanError,
      hasAnyCodexData: false
    }
    const request = {
      worktreeId: 'repo-1::/workspace/repo',
      terminalSessionId: 'tab-1',
      startedAt: completedAt - 120_000,
      completedAt
    }

    const beforeAttempt = createStoreWithState({
      scanState: failedScanState(completedAt - 60_000)
    })
    const beforeRefresh = vi.spyOn(beforeAttempt, 'refresh').mockResolvedValue(scanStateResult)
    await beforeAttempt.getAutomationRunUsage(request)

    expect(beforeRefresh).toHaveBeenCalledWith(true)

    // That forced scan failed: it recorded an attempt but no completion. Later
    // lookups must not keep forcing a full rescan of all Codex history.
    const afterAttempt = createStoreWithState({ scanState: failedScanState(completedAt + 1000) })
    const afterRefresh = vi.spyOn(afterAttempt, 'refresh').mockResolvedValue(scanStateResult)
    const usage = await afterAttempt.getAutomationRunUsage(request)

    expect(afterRefresh).toHaveBeenCalledWith(false)
    expect(usage.unavailableReason).toBe('scan_failed')
  })

  it('joins a scan that is already in flight when the run finished before it started', async () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const store = createStoreWithState({
      scanState: {
        enabled: true,
        lastScanStartedAt: null,
        lastScanCompletedAt: null,
        lastScanError: null
      }
    })
    // Prime the worktree fingerprint so an unforced refresh can return early.
    await store.refresh(true)

    const completedAt = Date.now() + 10_000
    vi.setSystemTime(new Date(completedAt + 1_000))

    let startScan = () => {}
    let finishScan = () => {}
    const scanStarted = new Promise<void>((resolve) => {
      startScan = resolve
    })
    const scanFinished = new Promise<void>((resolve) => {
      finishScan = resolve
    })
    vi.mocked(scanCodexUsageFilesViaWorker).mockImplementationOnce(async () => {
      startScan()
      await scanFinished
      return {
        processedFiles: [],
        sessions: [createWorktreeUsageSession(worktreeId)],
        dailyAggregates: []
      }
    })

    const inFlight = store.refresh(true)
    await scanStarted

    const usage = store.getAutomationRunUsage({
      worktreeId,
      terminalSessionId: 'session-1',
      startedAt: completedAt - 60_000,
      completedAt
    })
    finishScan()
    await inFlight

    // The in-flight scan's start time is not a finished attempt, so the lookup
    // forces and rides that scan instead of reading a pre-run cache.
    expect((await usage).status).toBe('known')
    expect((await usage).providerSessionId).toBe('session-1')
  })
})
