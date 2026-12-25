import { gitHubRepoParams } from '@/runtime/github-repo-rpc-params'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import type { GitHubPRActionResult } from '../../../../shared/github/pull-request-types'
import type { GitHubProjectMutationResult } from '../../../../shared/github/project-result-types'
import type { GitHubIssueUpdate } from '../../../../shared/issue-mutation-types'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  getGitHubRepoRoutingTarget,
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeHost
} from '@/lib/github-source-runtime-context'
import { isTwinRepo, runtimeTargetForRepoOwner } from '@/lib/repo-runtime-owner'
import { taskSourceRuntimeTarget } from '@/lib/task-source-runtime-target'
import { projectViewCacheKeyTarget } from '@/store/github/cache-identity'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { githubProjectHost } from '../../../../shared/github/project-identity'
import type { TaskSourceContext } from '../../../../shared/task-source-context'
import type { GitHubOwnerRepo } from '../../../../shared/github/pull-request-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-item-types'

// Why: for a Project row whose repo differs from the active workspace, mutations must target the row's actual repo via slug-addressed methods, else edits silently apply to the workspace's repo.
// Why: these edit methods return `{ ok, error }`; callers throw on `!ok` so useImmediateMutation (which expects throws on failure) works unchanged.
export function getGitHubMutationTarget(
  repoId: string | null | undefined,
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
): RuntimeClientTarget {
  // Why: even slug-addressed project-origin mutations must run on the backing repo's owner host when its id is known.
  const state = useAppStore.getState()
  const owner = runtimeTargetForRepoOwner(state, repoId)
  if (owner) {
    return owner
  }
  // Why: a twin is tracked on two hosts; only the row's own source may stand in for its owner.
  if (isTwinRepo(state, repoId) && !projectOrigin) {
    throw new Error(`No single host owns project ${repoId}.`)
  }
  // Why: an untracked repo's Project row goes to the host that loaded the row; any other
  // slug-addressed edit uses this computer's credentials, never the focused server.
  return projectOrigin ? projectViewCacheKeyTarget(projectOrigin.cacheKey) : { kind: 'local' }
}

export async function runIssueUpdate(args: {
  repoPath: string | null
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  issueRepo?: GitHubOwnerRepo | null
  number: number
  updates: GitHubIssueUpdate
}): Promise<void> {
  const issueRepo = args.projectOrigin
  if (issueRepo) {
    const target =
      args.sourceContext?.provider === 'github'
        ? taskSourceRuntimeTarget(args.sourceContext)
        : getGitHubMutationTarget(args.repoId, args.projectOrigin)
    const updateArgs = {
      owner: issueRepo.owner,
      repo: issueRepo.repo,
      host: githubProjectHost(issueRepo.host),
      number: args.number,
      updates: args.updates
    }
    const res = await callRuntimeRpc<GitHubProjectMutationResult>(
      target,
      'github.project.updateIssueBySlug',
      updateArgs,
      {
        timeoutMs: 30_000
      }
    )
    if (!res.ok) {
      throw new Error(res.error.message)
    }
    notifyWorkItemDetailsMutation(
      {
        repoPath: args.repoPath ?? '',
        repoId: args.repoId ?? undefined,
        sourceContext: args.sourceContext,
        type: 'issue',
        number: args.number
      },
      { local: target.kind !== 'environment' }
    )
    return
  }
  const runtimeHost = getGitHubSourceRuntimeHost(args.sourceContext)
  if (!args.repoPath && !runtimeHost) {
    throw new Error('No repo context available for this edit.')
  }
  const issueTarget = runtimeTargetForOwnerEnvironment(runtimeHost?.environmentId ?? null)
  const res = await callRuntimeRpc<GitHubPRActionResult>(
    issueTarget,
    'github.updateIssue',
    {
      ...gitHubRepoParams(
        issueTarget,
        getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? ''),
        {
          repoPath: args.repoPath ?? '',
          repoId: args.repoId,
          sourceContext: args.sourceContext
        }
      ),
      number: args.number,
      updates: args.updates,
      ...(args.issueRepo ? { ownerRepo: args.issueRepo } : {})
    },
    { timeoutMs: 30_000 }
  )
  if (!res.ok) {
    throw new Error(res.error)
  }
  if (runtimeHost) {
    notifyWorkItemDetailsMutation(
      {
        repoPath: args.repoPath ?? '',
        repoId: args.repoId ?? undefined,
        sourceContext: args.sourceContext,
        type: 'issue',
        number: args.number
      },
      { local: false }
    )
  }
}

export async function runWorkItemBodyUpdate(args: {
  item: GitHubWorkItem
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  body: string
  parsedSlug: GitHubOwnerRepo | null
}): Promise<void> {
  if (args.item.type === 'pr') {
    const targetSlug = args.projectOrigin
      ? {
          owner: args.projectOrigin.owner,
          repo: args.projectOrigin.repo,
          host: args.projectOrigin.host
        }
      : args.parsedSlug
    if (!targetSlug) {
      throw new Error('No GitHub repository context available for this pull request.')
    }
    if (!args.projectOrigin) {
      const repoTarget = getGitHubRepoRoutingTarget(
        useAppStore.getState(),
        args.item.repoId,
        args.sourceContext
      )
      if (args.repoPath || repoTarget.kind === 'environment') {
        await runRepoPullRequestUpdate(repoTarget, 'github.updatePR', {
          repoPath: args.repoPath,
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          number: args.item.number,
          prRepo: targetSlug,
          updates: { body: args.body }
        })
        return
      }
    }
    const target =
      args.sourceContext?.provider === 'github'
        ? taskSourceRuntimeTarget(args.sourceContext)
        : getGitHubMutationTarget(args.item.repoId, args.projectOrigin)
    const updateArgs = {
      owner: targetSlug.owner,
      repo: targetSlug.repo,
      host: githubProjectHost(targetSlug.host),
      number: args.item.number,
      updates: { body: args.body }
    }
    const res = await callRuntimeRpc<GitHubProjectMutationResult>(
      target,
      'github.project.updatePullRequestBySlug',
      updateArgs,
      {
        timeoutMs: 30_000
      }
    )
    if (!res.ok) {
      throw new Error(res.error.message)
    }
    if (target.kind === 'environment') {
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
    return
  }

  await runIssueUpdate({
    repoPath: args.repoPath,
    repoId: args.item.repoId,
    sourceContext: args.sourceContext,
    projectOrigin: args.projectOrigin,
    issueRepo: args.parsedSlug,
    number: args.item.number,
    updates: { body: args.body }
  })
}

async function runRepoPullRequestUpdate(
  target: RuntimeClientTarget,
  method: 'github.updatePR' | 'github.updatePRState',
  args: {
    repoPath: string | null
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    number: number
    prRepo?: GitHubOwnerRepo | null
    updates: { state: 'open' | 'closed' } | { body: string }
  }
): Promise<void> {
  const res = await callRuntimeRpc<GitHubPRActionResult>(
    target,
    method,
    {
      ...gitHubRepoParams(target, getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? ''), {
        repoPath: args.repoPath ?? '',
        repoId: args.repoId,
        sourceContext: args.sourceContext
      }),
      prNumber: args.number,
      prRepo: args.prRepo ?? null,
      updates: args.updates
    },
    { timeoutMs: 30_000 }
  )
  if (!res.ok) {
    throw new Error(res.error)
  }
  if (target.kind === 'environment') {
    notifyWorkItemDetailsMutation(
      {
        repoPath: args.repoPath ?? '',
        repoId: args.repoId ?? undefined,
        sourceContext: args.sourceContext,
        type: 'pr',
        number: args.number
      },
      { local: false }
    )
  }
}

export async function runPullRequestStateUpdate(args: {
  repoPath: string | null
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  number: number
  prRepo?: GitHubOwnerRepo | null
  updates: { state: 'open' | 'closed' }
}): Promise<void> {
  if (args.projectOrigin) {
    const target =
      args.sourceContext?.provider === 'github'
        ? taskSourceRuntimeTarget(args.sourceContext)
        : getGitHubMutationTarget(args.repoId, args.projectOrigin)
    const updateArgs = {
      owner: args.projectOrigin.owner,
      repo: args.projectOrigin.repo,
      host: githubProjectHost(args.projectOrigin.host),
      number: args.number,
      updates: args.updates
    }
    const res = await callRuntimeRpc<GitHubProjectMutationResult>(
      target,
      'github.project.updatePullRequestBySlug',
      updateArgs,
      {
        timeoutMs: 30_000
      }
    )
    if (!res.ok) {
      throw new Error(res.error.message)
    }
    if (target.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.repoId ?? undefined,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.number
        },
        { local: false }
      )
    }
    return
  }
  // Why: close/reopen must route by the repo owner host like merge (#6957).
  const target = getGitHubRepoRoutingTarget(useAppStore.getState(), args.repoId, args.sourceContext)
  if (!args.repoPath && target.kind !== 'environment') {
    throw new Error('No repo context available for this pull request.')
  }
  await runRepoPullRequestUpdate(target, 'github.updatePRState', args)
}
