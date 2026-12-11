import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import { clampLinearIssueListLimit } from '../../../shared/linear/issue-read-limits'
import { linearCollectionCacheKey } from '@/store/slices/linear/linear-cache'
import { getLinearReadScope, scopedLinearCacheKey } from '@/store/slices/linear/linear-slice-scope'
import { buildTaskPageLinearReadArgs } from './task-page-linear-issue-request'
import { projectTaskPageLinearReadRows } from './task-page-linear-cache-selectors'
import { LINEAR_ITEM_LIMIT } from './task-page-source-context'
import type { TaskPageGitLabLoadingModel } from './use-task-page-gitlab-loading'

type TaskPageLinearRead = Pick<
  TaskPageGitLabLoadingModel,
  | 'taskSource'
  | 'linearMode'
  | 'linearTaskSourceContext'
  | 'selectedLinearWorkspaceId'
  | 'linearAttributeFilter'
  | 'selectedLinearProject'
  | 'linearProjectTab'
  | 'linearProjectIssueLimit'
  | 'selectedLinearCustomView'
  | 'linearCustomViewIssueLimit'
  | 'appliedLinearSearch'
  | 'linearIssueLimit'
>

type TaskPageLinearReadCache = Pick<
  AppState,
  'settings' | 'getCachedLinearIssues' | 'linearProjectIssueCache' | 'linearCustomViewIssueCache'
>

export function selectTaskPageLinearCachedRows(
  store: TaskPageLinearReadCache,
  read: TaskPageLinearRead
): LinearIssue[] | undefined {
  if (read.taskSource !== 'linear') {
    return undefined
  }
  const { selectedLinearProject: project, selectedLinearCustomView: view } = read
  if (project?.workspaceId && read.linearProjectTab === 'issues') {
    const scope = getLinearReadScope(store.settings, read.linearTaskSourceContext)
    const key = scopedLinearCacheKey(
      scope,
      linearCollectionCacheKey(
        project.workspaceId,
        'project-issues',
        project.id,
        clampLinearIssueListLimit(read.linearProjectIssueLimit)
      )
    )
    return store.linearProjectIssueCache[key]?.data?.items
  }
  if (view?.model === 'issue' && view.workspaceId) {
    const scope = getLinearReadScope(store.settings, read.linearTaskSourceContext)
    const key = scopedLinearCacheKey(
      scope,
      linearCollectionCacheKey(
        view.workspaceId,
        'custom-view-issues',
        view.id,
        clampLinearIssueListLimit(read.linearCustomViewIssueLimit)
      )
    )
    return store.linearCustomViewIssueCache[key]?.data?.items
  }
  if (read.linearMode !== 'issues') {
    return undefined
  }
  const args = buildTaskPageLinearReadArgs({
    query: read.appliedLinearSearch,
    searchLimit: LINEAR_ITEM_LIMIT,
    listLimit: read.linearIssueLimit,
    attributeFilter: read.linearAttributeFilter,
    workspaceId: read.selectedLinearWorkspaceId
  })
  const cached = store.getCachedLinearIssues(args, {
    sourceContext: read.linearTaskSourceContext,
    workspaceId: read.selectedLinearWorkspaceId
  })
  return Array.isArray(cached) ? cached : cached?.items
}

export function useTaskPageLinearReadRows(
  read: TaskPageLinearRead,
  rows: LinearIssue[]
): LinearIssue[] {
  const cached = useAppStore((store) => selectTaskPageLinearCachedRows(store, read))
  return useMemo(() => projectTaskPageLinearReadRows(rows, cached), [rows, cached])
}
