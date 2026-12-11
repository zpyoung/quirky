import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'
import { useState } from 'react'
import { readScreenSnapshot, saveScreenSnapshot } from '../cache/screen-snapshot'
import { deviceRowKey } from '../device-store/device-rows'
import { taskListSnapshotSchema, type TaskListSnapshotRow } from './task-list-snapshot'
import { fetchJiraTaskIssues } from './mobile-jira-task-source'
import { isHostedTaskRepo, useCallback, useEffect, useRef } from './mobile-tasks-dependencies'
import {
  LINEAR_LIMIT,
  type TaskItem,
  buildPartialRepositoryNotice,
  sortLinearIssues,
  createGitLabTodoTask,
  createJiraTask,
  createLinearTask,
  taskTime
} from './mobile-tasks-legacy-foundation'
import { gitlabTodoListRead } from './mobile-task-list-operations'
import {
  linearAssignedIssueListRead,
  linearIssueSearchRead
} from './mobile-task-source-search-operations'
import {
  fetchMobileGitLabTaskPages,
  mergeMobileGitLabTaskPages,
  type MobileGitLabTaskPage
} from './mobile-gitlab-task-pages'

export function useMobileTasksTaskListLoading(model: ProviderLoadActionsModel) {
  const {
    appliedQuery,
    client,
    clientRef,
    connState,
    countGitHubItemPages,
    fetchGitHubItemsPage,
    githubMode,
    gitlabFilter,
    gitlabView,
    linearConnected,
    jiraConnection,
    jiraFilter,
    linearFilter,
    linearOrderBy,
    loadGenerationRef,
    provider,
    repoListEnsureLoaded,
    resetGitHubItemsState,
    selectedLinearTeamIds,
    selectedLinearWorkspaceId,
    effectiveRepoIds,
    setError,
    setGithubCurrentPage,
    setGithubPages,
    setGithubRepoSources,
    setGithubSourceErrors,
    setGithubSourceFallbacks,
    setGithubCountedTotalPages,
    setItems,
    setLoading,
    setRefreshing,
    taskStateHydrated,
    tasksSupported
  } = model
  const unsettledLoadRef = useRef(0)
  const { hostId } = model
  const listKey = deviceRowKey(
    'task-list-v1',
    JSON.stringify([
      provider,
      githubMode,
      appliedQuery.trim(),
      gitlabFilter,
      gitlabView,
      Array.from(effectiveRepoIds ?? []).sort(),
      linearFilter,
      linearOrderBy,
      selectedLinearWorkspaceId,
      Array.from(selectedLinearTeamIds ?? []).sort(),
      jiraFilter,
      jiraConnection?.selection
    ])
  )
  const lastListKey = `task-last-list-v1:${provider}`
  const lookupKey = taskStateHydrated ? listKey : lastListKey
  const [stored, setStored] = useState<{
    owner: string
    rows: TaskListSnapshotRow[]
    at: number
  } | null>(null)
  const [confirmedOwner, setConfirmedOwner] = useState<string | null>(null)
  const owner = `${hostId}\0${lookupKey}`
  const gitLabPagesRef = useRef<
    | (Pick<MobileGitLabTaskPage, 'items' | 'next'> & {
        owner: string
      })
    | null
  >(null)
  const [gitLabPageState, setGitLabPageState] = useState<{
    owner: string
    hasMore: boolean
    loading: boolean
  } | null>(null)
  useEffect(() => {
    if (
      !hostId ||
      connState === 'auth-failed' ||
      (taskStateHydrated && provider === 'github' && githubMode === 'project')
    ) {
      return
    }
    let stale = false
    void (async () => {
      const entry = await readScreenSnapshot(hostId, lookupKey)
      if (stale || lookupKey !== lastListKey) {
        return entry
      }
      const key = entry?.data
      return typeof key === 'string' && /^task-list-v1:[a-f0-9]{64}$/.test(key)
        ? readScreenSnapshot(hostId, key)
        : undefined
    })().then((snapshot) => {
      const rows = taskListSnapshotSchema.safeParse(snapshot?.data)
      if (!stale && snapshot && rows.success) {
        setStored({ owner, rows: rows.data, at: snapshot.savedAt })
      }
    })
    return () => {
      stale = true
    }
  }, [connState, githubMode, hostId, lastListKey, lookupKey, owner, provider, taskStateHydrated])
  const loadTasks = useCallback(
    async (options: { silent?: boolean; appendGitLab?: boolean } = {}): Promise<void> => {
      if (!client || connState !== 'connected' || !tasksSupported || !taskStateHydrated) {
        return
      }
      const append = options.appendGitLab ? gitLabPagesRef.current : null
      if (
        options.appendGitLab &&
        (provider !== 'gitlab' ||
          gitlabView === 'todos' ||
          append?.owner !== owner ||
          append.next.length === 0 ||
          unsettledLoadRef.current !== 0)
      ) {
        return
      }
      if (!append) {
        gitLabPagesRef.current = null
        setGitLabPageState(null)
      }
      const generation = loadGenerationRef.current + 1
      loadGenerationRef.current = generation
      unsettledLoadRef.current = generation
      const requestClient = client
      const isCurrent = () =>
        loadGenerationRef.current === generation && clientRef.current === requestClient
      setError('')
      if (append) {
        setGitLabPageState({ owner, hasMore: true, loading: true })
      } else if (options.silent) {
        setRefreshing(true)
      } else {
        setLoading(true)
      }
      const installItems = (rows: TaskItem[]) => {
        setItems(rows)
        setConfirmedOwner(owner)
        if (hostId) {
          saveScreenSnapshot(
            hostId,
            listKey,
            rows
              .slice(0, 150)
              .map(({ key, title, subtitle, status }) => ({ key, title, subtitle, status }))
          )
          saveScreenSnapshot(hostId, lastListKey, listKey)
        }
      }
      try {
        if (provider !== 'github' || githubMode !== 'items') {
          resetGitHubItemsState()
        }
        if (provider === 'linear' && !linearConnected) {
          setItems([])
          return
        }
        // Jira and Linear need repositories for workspace creation, not issue reads.
        const repoListRequest = repoListEnsureLoaded()
        void repoListRequest.catch(() => {})
        if (provider === 'jira') {
          if (!jiraConnection.connected) {
            setItems([])
            return
          }
          const issues = await fetchJiraTaskIssues(requestClient, {
            jql: appliedQuery,
            filter: jiraFilter,
            siteId: jiraConnection.selection
          })
          if (isCurrent()) {
            installItems(issues.map(createJiraTask))
          }
          return
        }
        const currentRepos = provider === 'linear' ? [] : await repoListRequest
        if (!isCurrent()) {
          return
        }
        // Why: project mode fetches no work items, but its rows are matched against
        // the repo list, so it must not return before loadRepos() has run.
        if (provider === 'github' && githubMode === 'project') {
          setItems([])
          return
        }
        if (provider === 'github' || provider === 'gitlab') {
          const supportedRepos = currentRepos.filter(isHostedTaskRepo)
          const queriedRepos =
            effectiveRepoIds.size === 0
              ? supportedRepos
              : supportedRepos.filter((repo) => effectiveRepoIds.has(repo.id))
          if (queriedRepos.length === 0) {
            if (!isCurrent()) {
              return
            }
            setItems([])
            resetGitHubItemsState()
            return
          }
          if (provider === 'github') {
            const page = await fetchGitHubItemsPage(requestClient, queriedRepos, 0, isCurrent)
            if (!isCurrent()) {
              return
            }
            setGithubRepoSources((current) => ({ ...current, ...page.sourcesByRepoId }))
            setGithubSourceErrors(page.sourceErrors)
            setGithubSourceFallbacks(page.sourceFallbacks)
            if (page.failedCount === queriedRepos.length) {
              throw new Error('Failed to load GitHub tasks')
            }
            setGithubPages([page.items])
            setGithubCurrentPage(0)
            installItems(page.items)
            if (effectiveRepoIds.size > 0) {
              void countGitHubItemPages(requestClient, queriedRepos, isCurrent).then(
                (totalPages) => {
                  if (isCurrent()) {
                    setGithubCountedTotalPages(totalPages)
                  }
                }
              )
            } else {
              // Why: the default all-repos view must not spend GitHub Search
              // quota on totals before the user narrows the repository scope.
              setGithubCountedTotalPages(null)
            }
            if (page.failedCount > 0) {
              setError(buildPartialRepositoryNotice(page.failedCount, queriedRepos.length))
            } else {
              setError('')
            }
            return
          }
          if (provider === 'gitlab' && gitlabView === 'todos') {
            const reply = await gitlabTodoListRead.request(requestClient, {
              repo: `id:${queriedRepos[0]!.id}`
            })
            // The reader answers rows it has checked, so `.map is not a function` and a to-do
            // with no `actionName` are both named at `gitlab.todos` instead of crashing the list.
            const todos = gitlabTodoListRead.interpret(reply)
            if (!isCurrent()) {
              return
            }
            if (todos == null) {
              setItems([])
              return
            }
            installItems(
              todos
                .map(createGitLabTodoTask)
                .sort((a, b) => taskTime(b.updatedAt) - taskTime(a.updatedAt))
            )
            return
          }
          const cursors = append?.next ?? queriedRepos.map((repo) => ({ repo, page: 1 }))
          const { items, next, failed } = await fetchMobileGitLabTaskPages(
            requestClient,
            cursors,
            gitlabFilter,
            appliedQuery.trim() || undefined,
            isCurrent
          )
          if (!isCurrent()) {
            return
          }
          if (!append && failed.length === cursors.length) {
            throw new Error(failed[0] ?? 'Failed to load GitLab tasks')
          }
          const rows = mergeMobileGitLabTaskPages(append?.items ?? [], items)
          gitLabPagesRef.current = { owner, items: rows, next }
          setGitLabPageState({ owner, hasMore: next.length > 0, loading: false })
          installItems(rows)
          if (failed.length === cursors.length) {
            setError(failed[0])
          } else if (failed.length > 0) {
            setError(buildPartialRepositoryNotice(failed.length, cursors.length))
          } else {
            setError('')
          }
        } else {
          const normalizedQuery = appliedQuery.trim()
          // A query searches and no query lists: two methods, so each arm sends its own
          // operation. Both project the reply through the same Linear item reader.
          const found = normalizedQuery
            ? linearIssueSearchRead.interpret(
                await linearIssueSearchRead.request(requestClient, {
                  query: normalizedQuery,
                  limit: LINEAR_LIMIT,
                  workspaceId: selectedLinearWorkspaceId ?? undefined
                })
              )
            : linearAssignedIssueListRead.interpret(
                await linearAssignedIssueListRead.request(requestClient, {
                  filter: linearFilter,
                  limit: LINEAR_LIMIT,
                  workspaceId: selectedLinearWorkspaceId ?? undefined
                })
              )
          const issues = found
          const filtered =
            selectedLinearTeamIds.size > 0
              ? issues.filter((issue) => selectedLinearTeamIds.has(issue.team.id))
              : issues
          const sorted = sortLinearIssues(filtered, linearOrderBy)
          if (!isCurrent()) {
            return
          }
          installItems(sorted.map(createLinearTask))
        }
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        if (append) {
          setGitLabPageState({ owner, hasMore: true, loading: false })
        } else {
          setItems([])
          resetGitHubItemsState()
        }
        setError(err instanceof Error ? err.message : 'Failed to load tasks')
      } finally {
        if (unsettledLoadRef.current === generation) {
          unsettledLoadRef.current = 0
        }
        if (isCurrent()) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [
      appliedQuery,
      client,
      connState,
      countGitHubItemPages,
      fetchGitHubItemsPage,
      gitlabFilter,
      gitlabView,
      githubMode,
      jiraConnection,
      jiraFilter,
      linearConnected,
      linearFilter,
      linearOrderBy,
      // resetGitHubItemsState is useCallback([]), so its identity never changes
      // and listing it here would only cost a line against the max-lines budget.
      repoListEnsureLoaded,
      provider,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId,
      effectiveRepoIds,
      taskStateHydrated,
      tasksSupported,
      hostId,
      listKey,
      lastListKey,
      owner
    ]
  )
  // Abandoning an in-flight load must release its spinners; a successor load in the same commit re-sets them.
  useEffect(
    () => () => {
      loadGenerationRef.current += 1
      if (unsettledLoadRef.current !== 0) {
        unsettledLoadRef.current = 0
        setLoading(false)
        setRefreshing(false)
      }
    },
    [loadTasks, loadGenerationRef, setLoading, setRefreshing]
  )
  const cachedTaskList =
    connState !== 'auth-failed' &&
    confirmedOwner !== owner &&
    stored?.owner === owner &&
    stored.rows.length > 0
      ? stored
      : null
  return Object.assign(model, {
    loadTasks,
    cachedTaskList,
    loadMoreGitLabTasks: () => loadTasks({ appendGitLab: true }),
    gitLabHasMore:
      provider === 'gitlab' && gitLabPageState?.owner === owner && gitLabPageState.hasMore,
    gitLabLoadingMore: gitLabPageState?.owner === owner && gitLabPageState.loading
  })
}

export type TaskListLoadingModel = ReturnType<typeof useMobileTasksTaskListLoading>
