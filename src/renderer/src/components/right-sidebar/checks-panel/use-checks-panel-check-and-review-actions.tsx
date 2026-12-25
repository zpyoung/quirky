import { forgeOwnerHostIdForWorkspace } from '@/runtime/forge-credential-target'
import React, { useCallback } from 'react'
import { toast } from 'sonner'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review-card-refresh'
import { checksPanelAsyncResultKey } from '../checks-panel-async-result-key'
import {
  buildFixBrokenChecksPrompt,
  getBrokenChecks,
  getCheckDetailsPromptKey
} from '../../pr-checks-fix-prompt'

import { loadGitLabJobLogDetails } from '@/runtime/gitlab-job-trace-client'
import { startFixChecksAgent } from '@/fork-hosted-review-sitter/fix-checks-agent-launch'
import { openChecksPanelHostedReviewUrl } from '../checks-panel-hosted-review-click-routing'
import { isMacPlatform } from '../../terminal-pane/terminal-link-open-hints'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host'
import type { PRCheckDetail, PRCheckRunDetails } from '../../../../../shared/github/check-types'
import type { PRComment } from '../../../../../shared/github/comment-types'
import type { GitHubPRStackMapNavigationModifiers } from '../GitHubPRStackMap'
import type { ChecksPanelCheckAndReviewActionsInput } from './check-and-review-action-dependencies'
import { checksPanelLoadErrorMessage } from './checks-panel-forge-owner'
import { pullRequestKeptAfterFailedLookup } from './pull-request-kept-after-failed-lookup'
import { useChecksPanelReviewLinkActions } from './use-checks-panel-review-link-actions'

function hasGitHubCheckHandle(check: PRCheckDetail): boolean {
  return Boolean(check.checkRunId || check.workflowRunId || check.url)
}

export function useChecksPanelCheckAndReviewActions(model: ChecksPanelCheckAndReviewActionsInput) {
  const {
    activeReview,
    activeWorktree,
    activeWorktreeId,
    asyncResultKeyRef,
    branch,
    checks,
    fetchHostedReviewForBranch,
    fetchPRCheckDetails,
    fetchPRChecks,
    fetchPRComments,
    fetchPRForBranch,
    gitLabProjectRefRef,
    gitLabPipelineCheck,
    isCurrentAsyncResult,
    isFixingChecksWithAI,
    linkedGitLabMR,
    panelContextKey,
    panelContextKeyRef,
    pr,
    prCacheKey,
    repo,
    setChecks,
    setChecksError,
    setChecksLoading,
    setComments,
    setCommentsError,
    setCommentsLoading,
    setIsFixingChecksWithAI,
    sourceControlAiActionsVisible,
    stateRequestKey
  } = model
  const handleFixChecksWithAI = useCallback(async (): Promise<void> => {
    if (
      !sourceControlAiActionsVisible ||
      isFixingChecksWithAI ||
      !activeWorktreeId ||
      !activeReview ||
      !repo
    ) {
      return
    }
    // a failed parent pipeline joins the prompt by name and link; it has no job log to load
    const fixChecks = gitLabPipelineCheck ? [gitLabPipelineCheck, ...checks] : checks
    const broken = getBrokenChecks(fixChecks)
    if (broken.length === 0) {
      toast.message(
        translate(
          'auto.components.right.sidebar.ChecksPanel.5594400d73',
          'No broken checks to fix.'
        )
      )
      return
    }
    const requestKey = stateRequestKey
    setIsFixingChecksWithAI(true)
    try {
      const checkRunDetailsByCheckKey: Record<string, PRCheckRunDetails> = {}
      await Promise.all(
        broken.slice(0, 5).map(async (check, index) => {
          const isGitLabJob = Boolean(check.gitlabJobId)
          if (
            !isGitLabJob &&
            (activeReview.provider === 'gitlab' || !hasGitHubCheckHandle(check))
          ) {
            return
          }
          try {
            // Why: GitLab job logs are now loadable, so the fix prompt gets the same
            // failure context the sidebar shows instead of check names alone.
            const details = isGitLabJob
              ? await loadGitLabJobLogDetails({
                  repoPath: repo.path,
                  repoId: repo.id,
                  repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
                  check,
                  projectRef: gitLabProjectRefRef.current
                })
              : await fetchPRCheckDetails(
                  repo.path,
                  {
                    checkRunId: check.checkRunId,
                    workflowRunId: check.workflowRunId,
                    checkName: check.name,
                    url: check.url,
                    prRepo: pr?.prRepo ?? null
                  },
                  { repoId: repo.id }
                )
            if (details) {
              checkRunDetailsByCheckKey[getCheckDetailsPromptKey(check, index)] = details
            }
          } catch {
            console.warn('[ChecksPanel] failed to load check details for AI fix prompt')
          }
        })
      )
      if (!isCurrentAsyncResult(requestKey)) {
        return
      }
      const basePrompt = buildFixBrokenChecksPrompt({
        reviewKind: activeReview.provider === 'gitlab' ? 'MR' : 'PR',
        reviewNumber: activeReview.number,
        reviewTitle: activeReview.title,
        reviewUrl: activeReview.url,
        checks: fixChecks,
        checkRunDetailsByCheckKey
      })
      const started = await startFixChecksAgent({
        repoId: repo.id,
        basePrompt,
        worktreeId: activeWorktreeId,
        groupId: activeWorktreeId,
        launchSource: 'task_page'
      })
      if (started) {
        toast.success(
          translate(
            'auto.components.right.sidebar.ChecksPanel.2ef90c9819',
            'Started an AI agent for the broken checks.'
          )
        )
      }
    } finally {
      setIsFixingChecksWithAI(false)
    }
  }, [
    activeReview,
    activeWorktreeId,
    checks,
    fetchPRCheckDetails,
    gitLabPipelineCheck,
    isCurrentAsyncResult,
    isFixingChecksWithAI,
    pr?.prRepo,
    repo,
    activeWorktree,
    sourceControlAiActionsVisible,
    stateRequestKey,
    setIsFixingChecksWithAI,
    gitLabProjectRefRef
  ])

  const refreshLinkedGitHubPullRequest = useCallback(
    async (linkedPRNumber: number): Promise<void> => {
      if (!repo || !branch) {
        return
      }
      const requestContextKey = panelContextKey
      const isCurrentRequestContext = (): boolean =>
        panelContextKeyRef.current === requestContextKey
      if (!isCurrentRequestContext()) {
        return
      }
      setChecks([])
      setComments([])
      setChecksLoading(true)
      setCommentsLoading(true)
      let requestKey: string | null = null
      try {
        let refreshedPR = await fetchPRForBranch(repo.path, branch, {
          force: true,
          repoId: repo.id,
          repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
          worktreeId: activeWorktreeId ?? undefined,
          linkedPRNumber
        })
        if (!isCurrentRequestContext()) {
          return
        }
        await refreshHostedReviewCard(fetchHostedReviewForBranch, {
          repoPath: repo.path,
          repoId: repo.id,
          branch,
          linkedGitHubPR: linkedPRNumber,
          linkedGitLabMR
        })
        if (!isCurrentRequestContext()) {
          return
        }
        refreshedPR ??= pullRequestKeptAfterFailedLookup({
          shownPR: pr,
          prCacheKey,
          linkedPR: linkedPRNumber
        })
        if (!refreshedPR) {
          return
        }
        const refreshedRequestKey = checksPanelAsyncResultKey(
          prCacheKey,
          branch,
          refreshedPR.number,
          refreshedPR.prRepo,
          refreshedPR.headSha
        )
        requestKey = refreshedRequestKey
        if (!isCurrentRequestContext()) {
          return
        }
        asyncResultKeyRef.current = refreshedRequestKey
        let staleComments: PRComment[] = []
        await Promise.all([
          fetchPRChecks(
            repo.path,
            refreshedPR.number,
            branch,
            refreshedPR.headSha,
            refreshedPR.prRepo,
            {
              force: true,
              throwOnError: true,
              repoId: repo.id,
              repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree)
            }
          )
            .then(
              (result) => {
                if (isCurrentAsyncResult(refreshedRequestKey)) {
                  setChecks(result)
                }
              },
              (err) => {
                if (!isCurrentAsyncResult(refreshedRequestKey)) {
                  return
                }
                console.warn('Failed to fetch PR checks:', err)
                setChecksError(checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo)))
              }
            )
            .finally(() => {
              if (isCurrentAsyncResult(refreshedRequestKey)) {
                setChecksLoading(false)
              }
            }),
          fetchPRComments(repo.path, refreshedPR.number, {
            force: true,
            repoId: repo.id,
            repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
            prRepo: refreshedPR.prRepo,
            onStaleCache: (cached) => {
              staleComments = cached
            }
          })
            .then(
              (result) => {
                if (isCurrentAsyncResult(refreshedRequestKey)) {
                  setComments(result)
                }
              },
              (err) => {
                if (!isCurrentAsyncResult(refreshedRequestKey)) {
                  return
                }
                console.warn('Failed to fetch PR comments:', err)
                setComments((loaded) => (loaded.length > 0 ? loaded : staleComments))
                setCommentsError(checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo)))
              }
            )
            .finally(() => {
              if (isCurrentAsyncResult(refreshedRequestKey)) {
                setCommentsLoading(false)
              }
            })
        ])
      } catch (err) {
        if (
          isCurrentRequestContext() &&
          (requestKey === null || isCurrentAsyncResult(requestKey))
        ) {
          console.warn('Failed to refresh linked GitHub PR:', err)
          const message = checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo))
          setChecksError(message)
          setCommentsError(message)
        }
      } finally {
        if (requestKey === null && isCurrentRequestContext()) {
          setChecksLoading(false)
          setCommentsLoading(false)
        }
        if (requestKey !== null && isCurrentAsyncResult(requestKey)) {
          setChecksLoading(false)
          setCommentsLoading(false)
        }
      }
    },
    [
      activeWorktree,
      activeWorktreeId,
      branch,
      fetchHostedReviewForBranch,
      fetchPRChecks,
      fetchPRComments,
      fetchPRForBranch,
      isCurrentAsyncResult,
      linkedGitLabMR,
      panelContextKey,
      pr,
      prCacheKey,
      repo,
      setChecksLoading,
      asyncResultKeyRef,
      setCommentsLoading,
      setChecks,
      setChecksError,
      panelContextKeyRef,
      setComments,
      setCommentsError
    ]
  )

  // Open hosted review in browser
  const handleOpenPR = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (activeReview?.url) {
        // Why: route through openHttpLink so PR/MR links honor the "open links in app" setting; Shift+Cmd/Ctrl is the escape hatch.
        openChecksPanelHostedReviewUrl({
          url: activeReview.url,
          event: event.nativeEvent,
          isMac: isMacPlatform(),
          worktreeId: activeWorktreeId
        })
      }
    },
    [activeReview, activeWorktreeId]
  )

  const handleOpenStackPR = useCallback(
    (url: string, modifiers: GitHubPRStackMapNavigationModifiers) => {
      openChecksPanelHostedReviewUrl({
        url,
        event: modifiers,
        isMac: isMacPlatform(),
        worktreeId: activeWorktreeId
      })
    },
    [activeWorktreeId]
  )

  const { handleUnlinkReview, handleLinkAnotherReview, handleLinkSuppressedPullRequest } =
    useChecksPanelReviewLinkActions(model, refreshLinkedGitHubPullRequest)
  return {
    handleFixChecksWithAI,
    refreshLinkedGitHubPullRequest,
    handleOpenPR,
    handleOpenStackPR,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  }
}

export type ChecksPanelCheckAndReviewActionsState = ReturnType<
  typeof useChecksPanelCheckAndReviewActions
>
