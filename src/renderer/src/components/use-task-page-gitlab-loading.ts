import type { TaskPageProviderMetadataModel } from './use-task-page-provider-metadata'
import { useCallback, useEffect, useRef, useState } from 'react'
import { gitLabApiFor } from '@/runtime/gitlab-owner-api'
import type { GitLabTodo } from '../../../shared/gitlab-types'
import {
  fetchGitLabTaskPages,
  gitLabTaskRepoSelector,
  mergeGitLabTaskPages,
  type GitLabTaskListFilter,
  type GitLabTaskPage
} from './task-page-gitlab-pages'
import { isGitLabIssueFilter, isGitLabMRFilter } from './task-page-source-context'

// rows and errors belong to the query that loaded them, so a changed filter never shows the previous filter's rows
export function gitLabListQueryKey(
  view: string,
  filter: string,
  involvement: string | null,
  reposKey: string
): string {
  return JSON.stringify([view, filter, view === 'mrs' ? involvement : null, reposKey])
}

type GitLabTaskRead = {
  key: string
  filter: GitLabTaskListFilter
  next: GitLabTaskPage[]
  loadingMore: boolean
}

type GitLabLoadingInput = Pick<
  TaskPageProviderMetadataModel,
  | 'selectedRepos'
  | 'selectedReposKey'
  | 'primaryRepo'
  | 'taskSource'
  | 'setGitlabItems'
  | 'setGitlabLoading'
  | 'setGitlabError'
  | 'gitlabRefreshNonce'
  | 'gitlabView'
  | 'setGitlabTodos'
  | 'setGitlabTodosLoading'
  | 'setGitlabTodosFailed'
  | 'activeGitlabFilter'
  | 'gitlabMRInvolvement'
  | 'gitlabItems'
  | 'gitlabError'
  | 'gitlabLoading'
  | 'displayedGitLabItems'
  | 'gitlabListQueryKey'
  | 'setGitlabListQueryKey'
>

type GitLabPaginationModel = {
  gitlabHasMore: boolean
  gitlabLoadingMore: boolean
  loadMoreGitLabItems: () => Promise<void>
}

export function useTaskPageGitLabLoading<Model extends GitLabLoadingInput>(
  model: Model
): Model & GitLabPaginationModel {
  const {
    selectedRepos,
    selectedReposKey,
    primaryRepo,
    taskSource,
    setGitlabItems,
    setGitlabLoading,
    setGitlabError,
    gitlabRefreshNonce,
    gitlabView,
    setGitlabTodos,
    setGitlabTodosLoading,
    setGitlabTodosFailed,
    activeGitlabFilter,
    gitlabMRInvolvement,
    gitlabListQueryKey: loadedListQueryKey,
    setGitlabListQueryKey
  } = model
  const currentListQueryKey = gitLabListQueryKey(
    gitlabView,
    activeGitlabFilter,
    gitlabMRInvolvement,
    selectedReposKey
  )
  const readKey = `${gitlabRefreshNonce}:${currentListQueryKey}`
  const activeRead = useRef<GitLabTaskRead | null>(null)
  const [pageStatus, setPageStatus] = useState({
    key: '',
    hasMore: false,
    loadingMore: false
  })
  useEffect(() => {
    if (taskSource !== 'gitlab' || gitlabView === 'todos') {
      return
    }
    const filter: GitLabTaskListFilter | null =
      gitlabView === 'issues'
        ? isGitLabIssueFilter(activeGitlabFilter)
          ? { view: 'issues', assignedToMe: activeGitlabFilter === 'assigned-to-me' }
          : null
        : isGitLabMRFilter(activeGitlabFilter)
          ? { view: 'mrs', state: activeGitlabFilter, involvement: gitlabMRInvolvement }
          : null
    if (!filter) {
      return
    }
    const read: GitLabTaskRead = { key: readKey, filter, next: [], loadingMore: false }
    activeRead.current = read
    setGitlabLoading(selectedRepos.length > 0)
    setGitlabError(null)
    setPageStatus({ key: readKey, hasMore: false, loadingMore: false })
    const isCurrent = () => activeRead.current === read
    void fetchGitLabTaskPages(
      selectedRepos.map((repo) => ({ repo, page: 1 })),
      filter,
      isCurrent
    ).then(({ items, next, errors }) => {
      if (!isCurrent()) {
        return
      }
      read.next = next
      setGitlabItems(mergeGitLabTaskPages([], items))
      setGitlabListQueryKey(currentListQueryKey)
      setPageStatus({ key: readKey, hasMore: next.length > 0, loadingMore: false })
      setGitlabError(items.length === 0 ? (errors[0] ?? null) : null)
      setGitlabLoading(false)
    })
    return () => {
      activeRead.current = null
    }
    // Why: the key identifies the selected repo fields and doesn't change on catalog refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskSource, readKey])

  const loadMoreGitLabItems = useCallback(async () => {
    const read = activeRead.current
    if (!read || read.key !== readKey || read.loadingMore || read.next.length === 0) {
      return
    }
    read.loadingMore = true
    setPageStatus({ key: readKey, hasMore: true, loadingMore: true })
    setGitlabError(null)
    const isCurrent = () => activeRead.current === read
    const { items, next, errors } = await fetchGitLabTaskPages(read.next, read.filter, isCurrent)
    if (!isCurrent()) {
      return
    }
    read.next = next
    read.loadingMore = false
    setGitlabItems((previous) => mergeGitLabTaskPages(previous, items))
    setGitlabError(errors[0] ?? null)
    setPageStatus({ key: readKey, hasMore: next.length > 0, loadingMore: false })
  }, [readKey, setGitlabError, setGitlabItems])

  // Why: Todos fetch has its own effect — different trigger (no chip filter) and data path (gl.todos is user-scoped, not repo-scoped).
  useEffect(() => {
    if (taskSource !== 'gitlab' || gitlabView !== 'todos') {
      return
    }
    setGitlabTodosFailed(false)
    setGitlabTodos([])
    if (!primaryRepo?.path) {
      setGitlabTodosLoading(false)
      return
    }
    let stale = false
    setGitlabTodosLoading(true)
    const selector = gitLabTaskRepoSelector(primaryRepo)
    void gitLabApiFor(selector)
      .todos(selector)
      .then((todos) => {
        if (!stale) {
          setGitlabTodos(todos as GitLabTodo[])
        }
      })
      .catch(() => {
        if (!stale) {
          setGitlabTodosFailed(true)
        }
      })
      .finally(() => {
        if (!stale) {
          setGitlabTodosLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [
    taskSource,
    gitlabView,
    gitlabRefreshNonce,
    primaryRepo,
    setGitlabTodosLoading,
    setGitlabTodosFailed,
    setGitlabTodos
  ])
  if (gitlabView !== 'todos' && loadedListQueryKey !== currentListQueryKey) {
    model.gitlabItems = []
    model.displayedGitLabItems = []
    model.gitlabError = null
    model.gitlabLoading = true
  }
  return Object.assign(model, {
    gitlabHasMore: pageStatus.key === readKey && pageStatus.hasMore,
    gitlabLoadingMore: pageStatus.key === readKey && pageStatus.loadingMore,
    loadMoreGitLabItems
  })
}
export type TaskPageGitLabLoadingModel = TaskPageProviderMetadataModel & GitLabPaginationModel
