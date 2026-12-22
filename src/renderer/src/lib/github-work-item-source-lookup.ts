import { gitHubRepoParams } from '@/runtime/github-repo-rpc-params'
import type { GitHubWorkItem, GitHubWorkItemDetails } from '../../../shared/github/work-item-types'
import type { TaskSourceContext } from '../../../shared/task-source-context'
import type { GitHubOwnerRepo } from '../../../shared/github/pull-request-types'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { forgeCredentialTarget } from '@/runtime/forge-credential-target'
import {
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeTarget
} from './github-source-runtime-context'

type GitHubWorkItemLookupArgs = {
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  number: number
  type?: 'issue' | 'pr'
}

type GitHubWorkItemByOwnerRepoLookupArgs = GitHubWorkItemLookupArgs & {
  owner: string
  repo: string
  host?: string
  type: 'issue' | 'pr'
}

type GitHubWorkItemDetailsLookupArgs = {
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  repoOwnerExecutionHostId?: ExecutionHostId
  number: number
  type: 'issue' | 'pr'
  ownerRepo?: GitHubOwnerRepo | null
  userRefresh?: boolean
}

function runtimeRepoId(args: Pick<GitHubWorkItemLookupArgs, 'repoId' | 'sourceContext'>): string {
  return getGitHubRuntimeRepoId(args.sourceContext, args.repoId)
}

export async function lookupGitHubWorkItemForSource(
  args: GitHubWorkItemLookupArgs
): Promise<GitHubWorkItem | null> {
  const target = getGitHubSourceRuntimeTarget(args.sourceContext)
  const item = await callRuntimeRpc<Omit<GitHubWorkItem, 'repoId'> | null>(
    target,
    'github.workItem',
    {
      ...gitHubRepoParams(target, runtimeRepoId(args), args),
      number: args.number,
      type: args.type
    },
    { timeoutMs: 30_000 }
  )
  return item ? ({ ...item, repoId: args.repoId } as GitHubWorkItem) : null
}

export async function lookupGitHubWorkItemByOwnerRepoForSource(
  args: GitHubWorkItemByOwnerRepoLookupArgs
): Promise<GitHubWorkItem | null> {
  const target = getGitHubSourceRuntimeTarget(args.sourceContext)
  const item = await callRuntimeRpc<Omit<GitHubWorkItem, 'repoId'> | null>(
    target,
    'github.workItemByOwnerRepo',
    {
      ...gitHubRepoParams(target, runtimeRepoId(args), args),
      owner: args.owner,
      ownerRepo: args.repo,
      ...(args.host ? { host: args.host } : {}),
      number: args.number,
      type: args.type
    },
    { timeoutMs: 30_000 }
  )
  return item ? ({ ...item, repoId: args.repoId } as GitHubWorkItem) : null
}

export async function lookupGitHubWorkItemDetailsForSource(
  args: GitHubWorkItemDetailsLookupArgs
): Promise<GitHubWorkItemDetails | null> {
  const sourceContext = args.sourceContext?.provider === 'github' ? args.sourceContext : undefined
  const target = forgeCredentialTarget({
    sourceContext,
    repoOwnerExecutionHostId: args.repoOwnerExecutionHostId
  })
  return callRuntimeRpc<GitHubWorkItemDetails | null>(
    target,
    'github.workItemDetails',
    {
      ...gitHubRepoParams(target, getGitHubRuntimeRepoId(sourceContext, args.repoId), {
        ...args,
        sourceContext
      }),
      number: args.number,
      type: args.type,
      ...(args.ownerRepo ? { ownerRepo: args.ownerRepo } : {}),
      ...(args.userRefresh ? { userRefresh: true } : {})
    },
    { timeoutMs: 30_000 }
  )
}
