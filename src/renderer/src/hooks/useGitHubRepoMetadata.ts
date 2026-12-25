import { localGitHubRepoParams } from '@/runtime/github-repo-rpc-params'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type { TaskSourceContext } from '../../../shared/task-source-context'
import type {
  GitHubAssignableUser,
  GitHubOwnerRepo
} from '../../../shared/github/pull-request-types'
import { githubRepoIdentityKey } from '../../../shared/github/repository-identity-key'
import { createMetadataRequestStore } from './metadata-request-cache'
import { useMetadataListRequest, type MetadataListState } from './useMetadataListRequest'

type GitHubMetadataOptions = {
  /** The repo owner's transport; absent reads through this app. */
  target?: RuntimeClientTarget | null
  ownerRepo?: GitHubOwnerRepo | null
  /** Names the owning host when one checkout is set up on several. */
  sourceContext?: TaskSourceContext | null
}

const ghLabelStore = createMetadataRequestStore<string[]>()
const ghAssigneeStore = createMetadataRequestStore<GitHubAssignableUser[]>()

export function useRepoLabels(
  repoPath: string | null,
  repoId?: string | null,
  options?: GitHubMetadataOptions
): MetadataListState<string> {
  const runtimeEnvironmentId =
    options?.target?.kind === 'environment' ? options.target.environmentId : null
  const repoSelector = repoId ?? repoPath ?? ''
  const ownerRepo = runtimeEnvironmentId ? null : options?.ownerRepo
  const repositoryKey = ownerRepo
    ? `${repoSelector}::${githubRepoIdentityKey(ownerRepo)}`
    : repoSelector
  const cacheKey =
    repoPath || repoId
      ? runtimeEnvironmentId
        ? `runtime:${runtimeEnvironmentId}:${repoSelector}`
        : repositoryKey
      : null

  return useMetadataListRequest({
    cacheKey,
    store: ghLabelStore,
    errorFallback: 'Failed to load labels',
    load: () =>
      callRuntimeRpc<string[]>(
        runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
        'github.listLabels',
        {
          ...(runtimeEnvironmentId
            ? { repo: repoSelector }
            : localGitHubRepoParams({ repoPath: repoPath ?? '', repoId })),
          ...(ownerRepo ? { ownerRepo } : {})
        },
        { timeoutMs: 15_000 }
      )
  })
}

export function useRepoAssignees(
  repoPath: string | null,
  repoId?: string | null,
  options?: GitHubMetadataOptions
): MetadataListState<GitHubAssignableUser> {
  const runtimeEnvironmentId =
    options?.target?.kind === 'environment' ? options.target.environmentId : null
  const repoSelector = repoId ?? repoPath ?? ''
  const ownerRepo = options?.ownerRepo
  const repositoryKey = ownerRepo
    ? `${repoSelector}::${githubRepoIdentityKey(ownerRepo)}`
    : repoSelector
  const cacheKey =
    repoPath || repoId
      ? runtimeEnvironmentId
        ? `runtime:${runtimeEnvironmentId}:${repositoryKey}`
        : repositoryKey
      : null

  return useMetadataListRequest({
    cacheKey,
    store: ghAssigneeStore,
    errorFallback: 'Failed to load assignees',
    load: () =>
      callRuntimeRpc<GitHubAssignableUser[]>(
        runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
        'github.listAssignableUsers',
        {
          ...(runtimeEnvironmentId
            ? { repo: repoSelector }
            : localGitHubRepoParams({
                repoPath: repoPath ?? '',
                repoId,
                sourceContext: options?.sourceContext
              })),
          ...(ownerRepo ? { ownerRepo } : {})
        },
        { timeoutMs: 15_000 }
      )
  })
}
