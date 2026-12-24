import type {
  AiVaultSessionTitle,
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault-session-title'
import type { AppState } from '@/store/types'
import {
  collectAiVaultTitleRequests,
  type AiVaultTitleRequest
} from './ai-vault-tab-title-requests'
import { isKnownHarnessInjectedUserTurnText } from '../../../shared/harness-injected-user-turns'
import { settleAiVaultTitleRequestBatches } from './ai-vault-tab-title-batches'
import { aiVaultTitleSyncInputsChanged } from './ai-vault-tab-title-sync-inputs'

const MISSING_TITLE_REFRESH_MS = 20_000
const LIVE_TITLE_REFRESH_MS = 5 * 60_000
const ACTIVE_WORKSPACE_TITLE_REFRESH_MS = 10_000

function requestIdentity(request: AiVaultTitleRequest): string {
  return `${request.executionHostId}\0${request.agent}\0${request.providerSession.id}`
}

function isClaudeHarnessTitle(title: { agent: string; title: string }): boolean {
  return title.agent === 'claude' && isKnownHarnessInjectedUserTurnText(title.title)
}

type SyncDependencies = {
  getState: () => AppState
  resolveSessionTitles: (args: AiVaultSessionTitlesArgs) => Promise<AiVaultSessionTitlesResult>
  subscribe: (listener: (state: AppState, previous: AppState) => void) => () => void
  scheduleReconcile?: (callback: () => void) => () => void
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout> | number
  clearTimer?: (timer: ReturnType<typeof setTimeout> | number) => void
  now?: () => number
}

function scheduleMicrotask(callback: () => void): () => void {
  let cancelled = false
  queueMicrotask(() => {
    if (!cancelled) {
      callback()
    }
  })
  return () => {
    cancelled = true
  }
}

function titleRefreshPeriod(
  state: AppState,
  request: AiVaultTitleRequest,
  stored: AiVaultSessionTitle | null | undefined
): number {
  if (request.worktreeId === state.activeWorktreeId) {
    return ACTIVE_WORKSPACE_TITLE_REFRESH_MS
  }
  return stored?.title.trim() && stored.kind === 'named'
    ? LIVE_TITLE_REFRESH_MS
    : MISSING_TITLE_REFRESH_MS
}

function titleReadKey(request: AiVaultTitleRequest): string {
  return `${request.tabId}\0${requestIdentity(request)}\0${request.providerSession.transcriptPath ?? ''}`
}

function nextLiveRefreshDelay(
  state: AppState,
  requests: AiVaultTitleRequest[],
  lastReadAt: ReadonlyMap<string, number>,
  now: number
): number | null {
  let earliest = Infinity
  const tabsById = new Map(
    Object.values(state.tabsByWorktree)
      .flat()
      .map((tab) => [tab.id, tab])
  )
  for (const request of requests) {
    if (request.refresh) {
      const stored = tabsById.get(request.tabId)?.aiVaultTitle
      const due =
        (lastReadAt.get(titleReadKey(request)) ?? now) + titleRefreshPeriod(state, request, stored)
      earliest = Math.min(earliest, due)
    }
  }
  return Number.isFinite(earliest) ? Math.max(0, earliest - now) : null
}

export function startAiVaultTabTitleSync(dependencies: SyncDependencies): () => void {
  const setTimer = dependencies.setTimer ?? setTimeout
  const now = dependencies.now ?? Date.now
  const clearTimer =
    dependencies.clearTimer ??
    ((timer: ReturnType<typeof setTimeout> | number) =>
      clearTimeout(timer as ReturnType<typeof setTimeout>))
  let refreshTimer: ReturnType<typeof setTimeout> | number | null = null
  let scanInFlight = false
  let scanAgain = false
  let scheduled = false
  let cancelScheduled: (() => void) | null = null
  let stopped = false
  let writing = false
  const clearedHarnessTitleTabs = new Set<string>()
  const lastReadAt = new Map<string, number>()

  const writeTitle = (tabId: string, title: AiVaultSessionTitle | null): void => {
    writing = true
    try {
      dependencies.getState().setAiVaultTabTitle(tabId, title)
    } finally {
      writing = false
    }
  }

  const resolveBatch = async (requests: AiVaultTitleRequest[]): Promise<void> => {
    const first = requests[0]!
    const result = await dependencies.resolveSessionTitles({
      executionHostScope: first.executionHostId,
      requests: requests.map((request) => ({
        agent: request.agent,
        sessionId: request.providerSession.id,
        ...(request.providerSession.transcriptPath
          ? { transcriptPath: request.providerSession.transcriptPath }
          : {})
      }))
    })
    if (stopped) {
      return
    }
    const titleByIdentity = new Map<string, AiVaultSessionTitle>()
    for (const title of result.titles) {
      // older hosts still name Claude sessions with harness markup such as /clear's command caveat
      if (title.title.trim() && !isClaudeHarnessTitle(title)) {
        titleByIdentity.set(`${first.executionHostId}\0${title.agent}\0${title.sessionId}`, {
          ...title,
          title: title.title.trim()
        })
      }
    }
    const currentByTabId = new Map(
      collectAiVaultTitleRequests(dependencies.getState()).map((request) => [
        request.tabId,
        request
      ])
    )
    for (const request of requests) {
      const current = currentByTabId.get(request.tabId)
      const title = titleByIdentity.get(requestIdentity(request))
      if (current && titleReadKey(current) === titleReadKey(request) && title) {
        writeTitle(request.tabId, title)
      }
    }
  }

  const reconcile = async (): Promise<void> => {
    scheduled = false
    if (stopped) {
      return
    }
    if (scanInFlight) {
      scanAgain = true
      return
    }
    if (refreshTimer !== null) {
      clearTimer(refreshTimer)
      refreshTimer = null
    }

    const state = dependencies.getState()
    const tabsById = new Map(
      Object.values(state.tabsByWorktree)
        .flat()
        .map((tab) => [tab.id, tab] as const)
    )
    const requests = collectAiVaultTitleRequests(state)
    const clock = now()
    const currentKeys = new Set<string>()
    const requestsToScan = requests.filter((request) => {
      const stored = tabsById.get(request.tabId)?.aiVaultTitle
      const identityMatches =
        stored?.agent === request.agent && stored.sessionId === request.providerSession.id
      const key = titleReadKey(request)
      currentKeys.add(key)
      const last = lastReadAt.get(key)
      const due = last === undefined || clock - last >= titleRefreshPeriod(state, request, stored)
      // drop a harness-markup title saved from an older host once per tab, and re-ask
      const savedHarnessTitle =
        identityMatches &&
        !clearedHarnessTitleTabs.has(request.tabId) &&
        isClaudeHarnessTitle(stored)
      if (savedHarnessTitle) {
        clearedHarnessTitleTabs.add(request.tabId)
      }
      if (stored && (!identityMatches || savedHarnessTitle)) {
        writeTitle(request.tabId, null)
      }
      if (request.refresh) {
        return due || savedHarnessTitle
      }
      return (
        savedHarnessTitle ||
        (last === undefined && (!identityMatches || !stored?.title.trim() || !stored.kind))
      )
    })
    for (const key of lastReadAt.keys()) {
      if (!currentKeys.has(key)) {
        lastReadAt.delete(key)
      }
    }

    if (requestsToScan.length > 0) {
      scanInFlight = true
      await settleAiVaultTitleRequestBatches(requestsToScan, resolveBatch)
      const finishedAt = now()
      for (const request of requestsToScan) {
        lastReadAt.set(titleReadKey(request), finishedAt)
      }
      scanInFlight = false
    }

    if (scanAgain) {
      scanAgain = false
      schedule()
    } else if (!stopped) {
      const currentState = dependencies.getState()
      const currentRequests = collectAiVaultTitleRequests(currentState)
      const refreshDelay = nextLiveRefreshDelay(currentState, currentRequests, lastReadAt, now())
      if (refreshDelay !== null) {
        refreshTimer = setTimer(schedule, refreshDelay)
      }
    }
  }

  function schedule(): void {
    if (scheduled || stopped) {
      return
    }
    scheduled = true
    cancelScheduled = (dependencies.scheduleReconcile ?? scheduleMicrotask)(() => {
      cancelScheduled = null
      void reconcile()
    })
  }

  const unsubscribe = dependencies.subscribe((state, previous) => {
    if (!writing && aiVaultTitleSyncInputsChanged(state, previous)) {
      schedule()
    }
  })
  schedule()

  return () => {
    stopped = true
    unsubscribe()
    cancelScheduled?.()
    cancelScheduled = null
    if (refreshTimer !== null) {
      clearTimer(refreshTimer)
    }
  }
}
