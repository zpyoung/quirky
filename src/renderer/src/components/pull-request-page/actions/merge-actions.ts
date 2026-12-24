import { gitHubRepoParams } from '@/runtime/github-repo-rpc-params'
import { normalizePRHeadSha } from '../../../../../shared/github/pull-request-head-sha'
import type { GitHubPRActionResult } from '../../../../../shared/github/pull-request-types'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { runPullRequestStateUpdate } from '@/components/github/github-work-item-edit-mutations'
import { getGitHubRuntimeRepoId } from '@/lib/github-source-runtime-context'
import { GITHUB_PR_MERGE_METHOD_LABELS } from '../../../../../shared/github/pull-request-merge-methods'
import type { resolveGitHubPRMergeMethods } from '../../../../../shared/github/pull-request-merge-methods'
import type {
  GitHubOwnerRepo,
  GitHubPRMergeMethod
} from '../../../../../shared/github/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/task-source-context'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'
import {
  mergeHeadFenceWarning,
  withMergeHeadFenceWarning
} from '@/runtime/merge-head-fence-warning'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { assertTaskPageGitHubDialogStateAuthority } from '@/components/task-page-github-dialog-state-authority'
import type { GitHubPRMergeStatePresentation } from '@/components/github-pr-merge-state'
import { refreshMergedPullRequest } from './refresh-merged-pull-request'

export async function changePullRequestState(args: {
  canMutateState: boolean
  statePending: boolean
  nextState: 'open' | 'closed'
  localState: GitHubWorkItem['state']
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  prRepo: GitHubOwnerRepo | null
  confirm: (options: {
    title: string
    description: string
    confirmLabel: string
    confirmVariant?: 'destructive' | 'default'
  }) => Promise<boolean>
  setStatePending: (value: boolean) => void
  applyStatePatch: (state: GitHubWorkItem['state']) => void
  onMutated: () => void
}): Promise<void> {
  if (!args.canMutateState || args.statePending) {
    return
  }
  const label =
    args.nextState === 'closed'
      ? translate('auto.components.PullRequestPage.77482513f8', 'Close')
      : translate('auto.components.PullRequestPage.2f5195c6a0', 'Reopen')
  const confirmed = await args.confirm({
    title: translate('auto.components.PullRequestPage.eec3706a6a', '{{value0}} PR #{{value1}}?', {
      value0: label,
      value1: args.item.number
    }),
    description:
      args.nextState === 'closed'
        ? translate(
            'auto.components.PullRequestPage.5a65651096',
            'This will close the pull request on GitHub.'
          )
        : translate(
            'auto.components.PullRequestPage.3d77438c92',
            'This will reopen the pull request on GitHub.'
          ),
    confirmLabel: label,
    confirmVariant: args.nextState === 'closed' ? 'destructive' : 'default'
  })
  if (!confirmed) {
    return
  }
  const previousState = args.localState
  args.setStatePending(true)
  // Why: without registry authority a search-lagged Tasks refetch silently reverts this row to its pre-mutation state.
  const authority = assertTaskPageGitHubDialogStateAuthority({
    repoId: args.item.repoId,
    itemId: args.item.id,
    state: args.nextState,
    sourceContext: args.sourceContext
  })
  args.applyStatePatch(args.nextState)
  try {
    await runPullRequestStateUpdate({
      repoPath: args.repoPath,
      repoId: args.repoId,
      sourceContext: args.sourceContext,
      projectOrigin: args.projectOrigin,
      number: args.item.number,
      prRepo: args.prRepo,
      updates: { state: args.nextState }
    })
    useAppStore.getState().recordFeatureInteraction('github-tasks')
    toast.success(
      args.nextState === 'closed'
        ? translate('auto.components.PullRequestPage.7aa3b5f706', 'Pull request closed')
        : translate('auto.components.PullRequestPage.710e47aa06', 'Pull request reopened')
    )
    args.onMutated()
  } catch (err) {
    if (authority.revert()) {
      args.applyStatePatch(previousState)
    }
    // Why: full sentences per state — interpolating the localized verb into a template mangles other locales.
    toast.error(
      err instanceof Error
        ? err.message
        : args.nextState === 'closed'
          ? translate(
              'auto.components.PullRequestPage.closePullRequestFailed',
              'Failed to close pull request'
            )
          : translate(
              'auto.components.PullRequestPage.reopenPullRequestFailed',
              'Failed to reopen pull request'
            )
    )
  } finally {
    args.setStatePending(false)
  }
}

export async function mergePullRequest(args: {
  mergeDisabled: boolean
  method: GitHubPRMergeMethod
  item: GitHubWorkItem
  /** The PR head the page shows; the host refuses the merge if GitHub's head moved past it. */
  expectedHeadSha: string | null
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  mergeTarget: RuntimeClientTarget
  confirm: (options: {
    title: string
    description: string
    confirmLabel: string
  }) => Promise<boolean>
  setMergePending: (value: boolean) => void
  applyStatePatch: (state: GitHubWorkItem['state']) => void
  onMutated: () => void
}): Promise<void> {
  if (args.mergeDisabled) {
    return
  }
  const label = GITHUB_PR_MERGE_METHOD_LABELS[args.method]
  const fenceWarning = await mergeHeadFenceWarning(args.mergeTarget)
  const confirmed = await args.confirm({
    title: translate('auto.components.PullRequestPage.eec3706a6a', '{{value0}} PR #{{value1}}?', {
      value0: label,
      value1: args.item.number
    }),
    description: withMergeHeadFenceWarning(
      args.item.baseRefName
        ? translate(
            'github.merge.destinationConfirmation',
            'This will merge into {{branch}} on GitHub.',
            { branch: args.item.baseRefName }
          )
        : translate(
            'auto.components.PullRequestPage.a63b3c159c',
            'This will update the pull request on GitHub.'
          ),
      fenceWarning
    ),
    confirmLabel: label
  })
  if (!confirmed) {
    return
  }
  args.setMergePending(true)
  try {
    const result = await callRuntimeRpc<GitHubPRActionResult>(
      args.mergeTarget,
      'github.mergePR',
      {
        ...gitHubRepoParams(
          args.mergeTarget,
          getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
          {
            repoPath: args.repoPath ?? '',
            repoId: args.repoId,
            sourceContext: args.sourceContext
          }
        ),
        prNumber: args.item.number,
        method: args.method,
        prRepo: args.prRepo,
        expectedHeadSha: normalizePRHeadSha(args.expectedHeadSha) ?? null
      },
      { timeoutMs: 30_000 }
    )
    if (!result.ok) {
      toast.error(
        result.error ||
          translate('auto.components.PullRequestPage.aae645d36d', 'Failed to merge pull request')
      )
      return
    }
    // Why: merge is confirmed here; hold 'merged' against search-lagged refetches.
    assertTaskPageGitHubDialogStateAuthority({
      repoId: args.item.repoId,
      itemId: args.item.id,
      state: 'merged',
      sourceContext: args.sourceContext
    })
    args.applyStatePatch('merged')
    void refreshMergedPullRequest(useAppStore.getState(), args).catch((error) => {
      console.warn('Failed to refresh merged pull request:', error)
    })
    if (args.mergeTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.item.number
        },
        { local: false }
      )
    }
    useAppStore.getState().recordFeatureInteraction('github-tasks')
    toast.success(translate('auto.components.PullRequestPage.c57873d721', 'Pull request merged'))
    args.onMutated()
  } catch (err) {
    toast.error(
      err instanceof Error
        ? err.message
        : translate('auto.components.PullRequestPage.aae645d36d', 'Failed to merge pull request')
    )
  } finally {
    args.setMergePending(false)
  }
}

export async function setPullRequestAutoMerge(args: {
  canMergeWithRepoContext: boolean
  mergePresentation: GitHubPRMergeStatePresentation
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  mergeTarget: RuntimeClientTarget
  mergeMethods: ReturnType<typeof resolveGitHubPRMergeMethods>
  expectedHeadSha: string | null
  setMergePending: (value: boolean) => void
  onMutated: () => void
}): Promise<void> {
  if (!args.canMergeWithRepoContext || !args.mergePresentation.autoMergeAction) {
    return
  }
  const enabled = args.mergePresentation.autoMergeAction.kind === 'enable'
  args.setMergePending(true)
  try {
    const result = await callRuntimeRpc<GitHubPRActionResult>(
      args.mergeTarget,
      'github.setPRAutoMerge',
      {
        ...gitHubRepoParams(
          args.mergeTarget,
          getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
          {
            repoPath: args.repoPath ?? '',
            repoId: args.repoId,
            sourceContext: args.sourceContext
          }
        ),
        prNumber: args.item.number,
        enabled,
        method: enabled ? args.mergeMethods.defaultMethod : undefined,
        prRepo: args.prRepo,
        expectedHeadSha: enabled ? (normalizePRHeadSha(args.expectedHeadSha) ?? null) : null
      },
      { timeoutMs: 30_000 }
    )
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    if (args.mergeTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.item.number
        },
        { local: false }
      )
    }
    useAppStore.getState().recordFeatureInteraction('github-tasks')
    toast.success(
      enabled
        ? translate('auto.components.PullRequestPage.5edbe7eefa', 'Auto-merge enabled')
        : translate('auto.components.PullRequestPage.0f5821b035', 'Auto-merge disabled')
    )
    args.onMutated()
  } catch (err) {
    toast.error(
      err instanceof Error
        ? err.message
        : enabled
          ? translate('auto.components.PullRequestPage.d31f4b508c', 'Failed to enable auto-merge')
          : translate('auto.components.PullRequestPage.973ef2fac9', 'Failed to disable auto-merge')
    )
  } finally {
    args.setMergePending(false)
  }
}
