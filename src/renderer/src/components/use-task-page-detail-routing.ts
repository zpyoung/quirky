import type { TaskPageGitHubIssueDraftModel } from './use-task-page-github-issue-draft'
import { useState, useMemo, useCallback } from 'react'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import type { JiraIssue } from '../../../shared/jira-types'
import { useAppStore } from '@/store'
import { useShallow } from 'zustand/react/shallow'
import { findTaskPageLinearIssue } from '@/components/task-page-cache-selectors'
import { getTaskSourceCacheScope } from '../../../shared/task-source-context'
import {
  findTaskPageJiraIssue,
  pickNewerJiraIssue
} from '@/components/task-page-jira-cache-selectors'
export function useTaskPageDetailRouting(model: TaskPageGitHubIssueDraftModel) {
  const {
    pageData,
    openTaskPage,
    linearTaskSourceContext,
    jiraTaskSourceContext,
    setDialogWorkItem
  } = model
  const [selectedLinearIssueIdState, setSelectedLinearIssueId] = useState<string | null>(null)
  const [selectedLinearIssueFallbackState, setSelectedLinearIssueFallback] =
    useState<LinearIssue | null>(null)
  const [selectedLinearIssueCanFloatState, setSelectedLinearIssueCanFloat] = useState(false)

  const selectedLinearIssueId = pageData.openLinearIssue?.id ?? selectedLinearIssueIdState
  const linearDetailSourceContext =
    pageData.openLinearSourceContext?.provider === 'linear' && pageData.openLinearIssue
      ? pageData.openLinearSourceContext
      : linearTaskSourceContext
  const linearDetailScope = linearDetailSourceContext
    ? getTaskSourceCacheScope(linearDetailSourceContext)
    : null
  const cachedSelectedLinearIssue = useAppStore((state) =>
    findTaskPageLinearIssue(
      state.linearIssueCache,
      state.linearSearchCache,
      state.linearListCache,
      selectedLinearIssueId,
      linearDetailScope
    )
  )
  const selectedLinearIssueFallback = pageData.openLinearIssue ?? selectedLinearIssueFallbackState
  const selectedLinearIssueCanFloat = pageData.openLinearIssue
    ? true
    : selectedLinearIssueCanFloatState
  const selectedLinearIssue = selectedLinearIssueId
    ? (cachedSelectedLinearIssue ?? selectedLinearIssueFallback)
    : null
  const setSelectedLinearIssue = useCallback(
    (
      issue: LinearIssue | null,
      options?: {
        allowOutsideList?: boolean
      }
    ) => {
      setSelectedLinearIssueCanFloat(Boolean(issue && options?.allowOutsideList))
      setSelectedLinearIssueId(issue?.id ?? null)
      setSelectedLinearIssueFallback(issue)
    },
    []
  )
  const clearSelectedLinearIssue = useCallback(() => {
    setSelectedLinearIssueCanFloat(false)
    setSelectedLinearIssueId(null)
    setSelectedLinearIssueFallback(null)
  }, [])
  const openLinearDetailPage = useCallback(
    (issue: LinearIssue) => {
      openTaskPage(
        {
          taskSource: 'linear',
          openLinearIssue: issue,
          openLinearSourceContext: linearTaskSourceContext
        },
        {
          recordTasksInteraction: false
        }
      )
    },
    [linearTaskSourceContext, openTaskPage]
  )
  const openRelatedLinearIssue = useCallback(
    (issue: LinearIssue) => {
      openLinearDetailPage(issue)
    },
    [openLinearDetailPage]
  )
  const [selectedJiraIssueKeyState, setSelectedJiraIssueKey] = useState<string | null>(null)
  const [selectedJiraIssueFallbackState, setSelectedJiraIssueFallback] = useState<JiraIssue | null>(
    null
  )
  const setSelectedJiraIssue = useCallback((issue: JiraIssue | null) => {
    setSelectedJiraIssueKey(issue?.key ?? null)
    setSelectedJiraIssueFallback(issue)
  }, [])
  const closeTaskDetailPage = useCallback(() => {
    setSelectedJiraIssue(null)
    const state = useAppStore.getState()
    const currentEntry = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
    if (
      typeof currentEntry === 'object' &&
      currentEntry.kind === 'task-detail' &&
      state.worktreeNavHistoryIndex > 0
    ) {
      state.goBackWorktree()
      return
    }
    setDialogWorkItem(null)
    clearSelectedLinearIssue()
    useAppStore.setState((s) => ({
      taskPageData: {
        ...s.taskPageData,
        openGitHubWorkItem: undefined,
        openGitHubSourceContext: undefined,
        openGitHubInitialTab: undefined,
        openGitLabWorkItem: undefined,
        openGitLabSourceContext: undefined,
        openLinearIssue: undefined,
        openLinearSourceContext: undefined,
        openJiraIssue: undefined,
        openJiraSourceContext: undefined
      }
    }))
  }, [clearSelectedLinearIssue, setDialogWorkItem, setSelectedJiraIssue])
  const selectedJiraIssueKey = pageData.openJiraIssue?.key ?? selectedJiraIssueKeyState
  const selectedJiraIssueFallback = pageData.openJiraIssue ?? selectedJiraIssueFallbackState
  const jiraCacheSnapshot = useAppStore(
    useShallow((s) => ({
      issueCache: s.jiraIssueCache,
      searchCache: s.jiraSearchCache
    }))
  )
  const selectedJiraSiteId =
    selectedJiraIssueFallback?.siteId ?? pageData.openJiraIssue?.siteId ?? null
  const cachedSelectedJiraIssue = useMemo(
    () =>
      findTaskPageJiraIssue(
        jiraCacheSnapshot.issueCache,
        jiraCacheSnapshot.searchCache,
        selectedJiraIssueKey,
        { sourceContext: jiraTaskSourceContext, siteId: selectedJiraSiteId }
      ),
    [
      jiraCacheSnapshot.issueCache,
      jiraCacheSnapshot.searchCache,
      selectedJiraIssueKey,
      jiraTaskSourceContext,
      selectedJiraSiteId
    ]
  )
  const selectedJiraIssue = selectedJiraIssueKey
    ? cachedSelectedJiraIssue && selectedJiraIssueFallback
      ? pickNewerJiraIssue(selectedJiraIssueFallback, cachedSelectedJiraIssue)
      : (cachedSelectedJiraIssue ?? selectedJiraIssueFallback)
    : null
  const jiraDetailSourceContext = useMemo(() => {
    if (
      selectedJiraIssue &&
      pageData.openJiraSourceContext?.provider === 'jira' &&
      pageData.openJiraIssue?.key === selectedJiraIssue.key &&
      pageData.openJiraIssue.siteId === selectedJiraIssue.siteId
    ) {
      return pageData.openJiraSourceContext
    }
    return jiraTaskSourceContext
  }, [
    jiraTaskSourceContext,
    pageData.openJiraIssue,
    pageData.openJiraSourceContext,
    selectedJiraIssue
  ])
  const openJiraDetailPage = useCallback(
    (issue: JiraIssue) => {
      openTaskPage(
        {
          taskSource: 'jira',
          openJiraIssue: issue,
          openJiraSourceContext: jiraTaskSourceContext
        },
        {
          recordTasksInteraction: false
        }
      )
    },
    [jiraTaskSourceContext, openTaskPage]
  )

  // Linear tab state
  const nextModel = model as typeof model & {
    selectedLinearIssueId: typeof selectedLinearIssueId
    setSelectedLinearIssueId: typeof setSelectedLinearIssueId
    selectedLinearIssueFallback: typeof selectedLinearIssueFallback
    setSelectedLinearIssueFallback: typeof setSelectedLinearIssueFallback
    selectedLinearIssueCanFloat: typeof selectedLinearIssueCanFloat
    setSelectedLinearIssueCanFloat: typeof setSelectedLinearIssueCanFloat
    cachedSelectedLinearIssue: typeof cachedSelectedLinearIssue
    selectedLinearIssue: typeof selectedLinearIssue
    linearDetailSourceContext: typeof linearDetailSourceContext
    setSelectedLinearIssue: typeof setSelectedLinearIssue
    clearSelectedLinearIssue: typeof clearSelectedLinearIssue
    openLinearDetailPage: typeof openLinearDetailPage
    openRelatedLinearIssue: typeof openRelatedLinearIssue
    closeTaskDetailPage: typeof closeTaskDetailPage
    selectedJiraIssueKey: typeof selectedJiraIssueKey
    setSelectedJiraIssueKey: typeof setSelectedJiraIssueKey
    selectedJiraIssueFallback: typeof selectedJiraIssueFallback
    setSelectedJiraIssueFallback: typeof setSelectedJiraIssueFallback
    jiraCacheSnapshot: typeof jiraCacheSnapshot
    cachedSelectedJiraIssue: typeof cachedSelectedJiraIssue
    selectedJiraIssue: typeof selectedJiraIssue
    jiraDetailSourceContext: typeof jiraDetailSourceContext
    setSelectedJiraIssue: typeof setSelectedJiraIssue
    openJiraDetailPage: typeof openJiraDetailPage
  }
  nextModel.selectedLinearIssueId = selectedLinearIssueId
  nextModel.setSelectedLinearIssueId = setSelectedLinearIssueId
  nextModel.selectedLinearIssueFallback = selectedLinearIssueFallback
  nextModel.setSelectedLinearIssueFallback = setSelectedLinearIssueFallback
  nextModel.selectedLinearIssueCanFloat = selectedLinearIssueCanFloat
  nextModel.setSelectedLinearIssueCanFloat = setSelectedLinearIssueCanFloat
  nextModel.cachedSelectedLinearIssue = cachedSelectedLinearIssue
  nextModel.selectedLinearIssue = selectedLinearIssue
  nextModel.linearDetailSourceContext = linearDetailSourceContext
  nextModel.setSelectedLinearIssue = setSelectedLinearIssue
  nextModel.clearSelectedLinearIssue = clearSelectedLinearIssue
  nextModel.openLinearDetailPage = openLinearDetailPage
  nextModel.openRelatedLinearIssue = openRelatedLinearIssue
  nextModel.closeTaskDetailPage = closeTaskDetailPage
  nextModel.selectedJiraIssueKey = selectedJiraIssueKey
  nextModel.setSelectedJiraIssueKey = setSelectedJiraIssueKey
  nextModel.selectedJiraIssueFallback = selectedJiraIssueFallback
  nextModel.setSelectedJiraIssueFallback = setSelectedJiraIssueFallback
  nextModel.jiraCacheSnapshot = jiraCacheSnapshot
  nextModel.cachedSelectedJiraIssue = cachedSelectedJiraIssue
  nextModel.selectedJiraIssue = selectedJiraIssue
  nextModel.jiraDetailSourceContext = jiraDetailSourceContext
  nextModel.setSelectedJiraIssue = setSelectedJiraIssue
  nextModel.openJiraDetailPage = openJiraDetailPage
  return nextModel
}
export type TaskPageDetailRoutingModel = ReturnType<typeof useTaskPageDetailRouting>
