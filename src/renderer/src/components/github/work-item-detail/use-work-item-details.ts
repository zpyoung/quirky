import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { resolveGitHubItemUrlRepository } from '@/components/github/github-work-item-identity'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'
import { canUseGitHubRepoContext } from '@/lib/github-source-runtime-context'
import { lookupGitHubWorkItemDetailsForSource } from '@/lib/github-work-item-source-lookup'
import { useAppStore } from '@/store'
import type { PRComment } from '../../../../../shared/github/comment-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-item-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/task-source-context'
import {
  WORK_ITEM_DETAILS_FRESH_MS,
  WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE,
  getWorkItemDetailsCacheKey,
  invalidateWorkItemDetailsCacheByMatch,
  invalidateWorkItemDetailsCacheForKey,
  subscribeWorkItemDetailsCache,
  touchWorkItemDetailsCache,
  workItemDetailsCache
} from './details-cache'

/** Writes a finished fetch back unless the entry was invalidated or refetched meanwhile. */
function settleDetailsFetch(
  detailsCacheKey: string,
  inflight: Promise<GitHubWorkItemDetails | null>
): void {
  const settle = (result: GitHubWorkItemDetails | null, error?: string): void => {
    const prev = workItemDetailsCache.get(detailsCacheKey)
    if (prev?.pending !== inflight) {
      return
    }
    touchWorkItemDetailsCache(
      detailsCacheKey,
      result
        ? { details: result, fetchedAt: Date.now() }
        : { details: prev.details, fetchedAt: prev.fetchedAt, error }
    )
  }
  inflight.then(
    (result) =>
      // Why: null means unavailable or not found; keep what is cached instead of blanking it.
      settle(
        result,
        workItemDetailsCache.get(detailsCacheKey)?.details
          ? undefined
          : WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE
      ),
    (error: unknown) =>
      settle(null, error instanceof Error ? error.message : 'Failed to load details')
  )
}

/**
 * Loads one issue or pull request through the shared stale-while-revalidate cache and owns the
 * state every detail surface edits optimistically: comments, open/closed state and labels.
 */
export function useGitHubWorkItemDetails({
  workItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin
}: {
  workItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubWorkItemProjectOrigin
}) {
  // Why: the cache key must include issue source preference so toggling origin/upstream for the same issue number doesn't read the wrong repo's details.
  const issueSourcePreference = useAppStore((s) => {
    if (!repoPath && !effectiveRepoId) {
      return undefined
    }
    return s.repos.find((r) => (effectiveRepoId ? r.id === effectiveRepoId : r.path === repoPath))
      ?.issueSourcePreference
  })
  const canUseDetailsRepoContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const issueRepository = useMemo(
    () =>
      workItem?.type === 'issue'
        ? (projectOrigin ?? resolveGitHubItemUrlRepository(workItem))
        : null,
    [projectOrigin, workItem]
  )
  const detailsCacheKey = useMemo(() => {
    if (!workItem || !effectiveRepoId || !canUseDetailsRepoContext) {
      return null
    }
    return getWorkItemDetailsCacheKey({
      repoPath: repoPath ?? '',
      repoId: effectiveRepoId,
      issueSourcePreference,
      sourceContext,
      sourceCacheScope:
        sourceContext?.provider === 'github'
          ? getTaskSourceCacheScope(sourceContext)
          : workItem.repoHostId,
      type: workItem.type,
      number: workItem.number,
      ownerRepo: issueRepository
    })
  }, [
    canUseDetailsRepoContext,
    repoPath,
    effectiveRepoId,
    sourceContext,
    workItem,
    issueSourcePreference,
    issueRepository
  ])

  // Why: hold comments added before the detail fetch resolves so they merge into the result instead of being overwritten.
  const optimisticCommentsRef = useRef(new Map<string, PRComment[]>())
  // Why: distinguish "reopen same item" from "switch item" — reopen must keep optimistic comments since gh's 60s cache omits the just-posted one.
  const prevItemIdRef = useRef<string | null>(null)

  const cachedEntry = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(
      () => (detailsCacheKey ? workItemDetailsCache.get(detailsCacheKey) : undefined),
      [detailsCacheKey]
    )
  )

  // Why: bumped on cold open (no cached details yet) so the details memo re-runs and surfaces the optimistic comment before the fetch lands.
  const [optimisticTick, setOptimisticTick] = useState(0)

  const details = useMemo<GitHubWorkItemDetails | null>(() => {
    const cachedDetails = cachedEntry?.details ?? null
    const optimistic = optimisticCommentsRef.current.get(detailsCacheKey ?? '') ?? []
    if (!cachedDetails) {
      return optimistic.length > 0 && workItem
        ? { item: workItem, body: '', comments: optimistic }
        : null
    }
    const ids = new Set(cachedDetails.comments.map((comment) => comment.id))
    const missing = optimistic.filter((comment) => !ids.has(comment.id))
    return missing.length === 0
      ? cachedDetails
      : { ...cachedDetails, comments: [...cachedDetails.comments, ...missing] }
    // Why: optimisticTick forces this ref-reading memo to re-run on cold-open writes; lint can't see the dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cachedEntry, workItem, detailsCacheKey, optimisticTick])

  // Why: if a cross-window mutation invalidates the open item's entry (cachedEntry undefined, fetch deps unchanged), bump a tick to force the refetch.
  const [refetchTick, setRefetchTick] = useState(0)
  useEffect(() => {
    if (workItem && detailsCacheKey && !cachedEntry) {
      setRefetchTick((n) => n + 1)
    }
  }, [workItem, detailsCacheKey, cachedEntry])

  const fetchDetails = useCallback(
    (userRefresh = false, showRefreshing = true) => {
      if (!workItem || !effectiveRepoId || !detailsCacheKey) {
        return
      }
      const openingItem = workItem.id !== prevItemIdRef.current
      if (openingItem) {
        optimisticCommentsRef.current.clear()
      }
      prevItemIdRef.current = workItem.id

      const cached = workItemDetailsCache.get(detailsCacheKey)
      const rowIsNewer =
        cached?.details &&
        Date.parse(workItem.updatedAt) > Date.parse(cached.details.item.updatedAt)
      const hasFreshData =
        cached?.details &&
        !rowIsNewer &&
        Date.now() - cached.fetchedAt <= WORK_ITEM_DETAILS_FRESH_MS
      const stalePullRequest = workItem.type === 'pr' && Boolean(cached?.details) && !hasFreshData
      const bypassCache = userRefresh || Boolean(rowIsNewer) || stalePullRequest
      if (cached?.pendingUserRefresh) {
        if (
          showRefreshing &&
          (userRefresh || rowIsNewer || (openingItem && stalePullRequest)) &&
          !cached.showRefreshing
        ) {
          touchWorkItemDetailsCache(detailsCacheKey, { ...cached, showRefreshing: true })
        }
        return
      }
      if (!userRefresh && (hasFreshData || cached?.pending)) {
        return
      }

      const inflight = lookupGitHubWorkItemDetailsForSource({
        repoPath: repoPath ?? '',
        repoId: effectiveRepoId,
        repoOwnerExecutionHostId:
          sourceContext?.provider === 'github' ? undefined : workItem.repoHostId,
        sourceContext,
        number: workItem.number,
        type: workItem.type,
        ownerRepo: issueRepository,
        userRefresh: bypassCache
      })
      touchWorkItemDetailsCache(detailsCacheKey, {
        details: cached?.details ?? null,
        fetchedAt: cached?.fetchedAt ?? 0,
        pending: inflight,
        pendingUserRefresh: bypassCache,
        showRefreshing: showRefreshing && bypassCache,
        error: cached?.error
      })
      settleDetailsFetch(detailsCacheKey, inflight)
    },
    [repoPath, effectiveRepoId, sourceContext, workItem, detailsCacheKey, issueRepository]
  )

  useEffect(() => {
    fetchDetails()
  }, [fetchDetails, refetchTick])

  const refreshDetails = useCallback(() => fetchDetails(true), [fetchDetails])

  const displayWorkItem = useMemo<GitHubWorkItem | null>(() => {
    if (!workItem || !details?.item) {
      return workItem
    }
    const rowIsNewer = Date.parse(workItem.updatedAt) > Date.parse(details.item.updatedAt)
    return rowIsNewer
      ? { ...details.item, ...workItem, mergeDependency: details.item.mergeDependency }
      : {
          ...workItem,
          ...details.item,
          repoId: workItem.repoId,
          mergeDependency: details.item.mergeDependency
        }
  }, [details?.item, workItem])

  const fetchDetailsRef = useRef(fetchDetails)
  useLayoutEffect(() => {
    fetchDetailsRef.current = fetchDetails
  }, [fetchDetails])
  const pollOpenPullRequest = displayWorkItem?.type === 'pr' && displayWorkItem.state === 'open'
  useEffect(() => {
    if (!pollOpenPullRequest || !detailsCacheKey) {
      return
    }
    const refreshVisibleDetails = (): void => {
      if (
        document.visibilityState !== 'hidden' &&
        !workItemDetailsCache.get(detailsCacheKey)?.pending
      ) {
        fetchDetailsRef.current(true, false)
      }
    }
    const timer = setInterval(refreshVisibleDetails, WORK_ITEM_DETAILS_FRESH_MS)
    document.addEventListener('visibilitychange', refreshVisibleDetails)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisibleDetails)
    }
  }, [detailsCacheKey, pollOpenPullRequest])

  const appendOptimisticComment = useCallback(
    (comment: PRComment) => {
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      // Why: skip refreshDetails() — gh's 60s cache would overwrite the optimistic comment; next open picks up the server version.
      const optimisticKey = detailsCacheKey ?? ''
      const optimisticComments = optimisticCommentsRef.current.get(optimisticKey) ?? []
      optimisticCommentsRef.current.set(optimisticKey, [...optimisticComments, comment])
      const prev = detailsCacheKey ? workItemDetailsCache.get(detailsCacheKey) : undefined
      if (detailsCacheKey && prev?.details) {
        if (!prev.details.comments.some((existing) => existing.id === comment.id)) {
          // Why: write through the module cache so concurrent surfaces re-render; mark fetchedAt stale (0) so next open refetches server fields.
          touchWorkItemDetailsCache(detailsCacheKey, {
            ...prev,
            details: { ...prev.details, comments: [...prev.details.comments, comment] },
            fetchedAt: 0,
            error: undefined
          })
          return
        }
      }
      setOptimisticTick((n) => n + 1)
    },
    [detailsCacheKey]
  )

  const invalidateCurrentDetailsCache = useCallback((): void => {
    if (!workItem) {
      return
    }
    // Why: local repos invalidate all source-pref variants; runtime-only entries need their exact source-scoped key (no local path).
    if (repoPath) {
      invalidateWorkItemDetailsCacheByMatch({
        repoPath,
        repoId: effectiveRepoId ?? undefined,
        type: workItem.type,
        number: workItem.number
      })
      return
    }
    if (detailsCacheKey) {
      invalidateWorkItemDetailsCacheForKey(detailsCacheKey)
    }
  }, [detailsCacheKey, effectiveRepoId, repoPath, workItem])

  const [localState, setLocalState] = useState<GitHubWorkItem['state']>(workItem?.state ?? 'open')
  const [localLabels, setLocalLabels] = useState<string[]>(workItem?.labels ?? [])
  const workItemId = workItem?.id
  const workItemLabels = workItem?.labels
  // prefer the newer source so reopening cannot turn a merged PR back into an open one.
  const resolvedState = displayWorkItem?.state
  useEffect(() => {
    if (resolvedState) {
      setLocalState(resolvedState)
    }
    if (workItemLabels) {
      setLocalLabels(workItemLabels)
    }
  }, [workItemId, resolvedState, workItemLabels])

  return {
    canUseDetailsRepoContext,
    detailsCacheKey,
    details,
    loading: !!cachedEntry?.pending && !cachedEntry.details,
    refreshing: cachedEntry?.showRefreshing === true,
    error: cachedEntry?.error && !cachedEntry.details ? cachedEntry.error : null,
    detailsLoaded: Boolean(cachedEntry?.details),
    displayWorkItem,
    localState,
    setLocalState,
    localLabels,
    setLocalLabels,
    appendOptimisticComment,
    invalidateCurrentDetailsCache,
    refreshDetails
  }
}
